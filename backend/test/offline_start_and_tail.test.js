import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokyo-offline-tail-test-'));
process.chdir(tmpDir);

let mockStep = 0;
let mockMode = 'tail';
let receivedRequests = [];
const mockServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const parsed = JSON.parse(body || '{}');
    receivedRequests.push(parsed);
    const step = mockStep++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (content, finishReason = null, extraDelta = null) => {
      const delta = { ...(content ? { content } : {}), ...(extraDelta || {}) };
      const payload = {
        choices: [{ delta, finish_reason: finishReason }],
      };
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };
    if (mockMode === 'prohibited_zero') {
      res.write(`data: ${JSON.stringify({ error: { message: 'PROHIBITED_CONTENT: blocked before text' } })}\n\n`);
      emit('', 'content_filter');
    } else if (mockMode === 'prohibited_mid') {
      if (step === 0) {
        emit('<now_plot>客厅灯光暖黄，她欲言又止地停在门边', 'content_filter');
        res.write(`data: ${JSON.stringify({ error: { message: 'PROHIBITED_CONTENT: cut mid-way' } })}\n\n`);
      } else {
        emit('，轻声把门合上。</now_plot>\n<action>\n[Opt1:💬] 叫住她\n</action>', 'stop');
      }
    } else if (mockMode === 'thinking_only_then_ok') {
      if (step === 0) {
        emit('', null, { reasoning_content: '正在反复思考剧情结构与角色细节...' });
        emit('', 'stop');
      } else {
        emit('完整回复正文。', 'stop');
      }
    } else if (step === 0) {
      // Finishes cleanly right at </action> WITHOUT <scene_ill>
      emit('<now_plot>客厅里安静了下来，她低头端起汤碗。</now_plot>\n<action>\n[Opt1:💬] 追问她刚才的话\n</action>', null);
      emit('', 'stop');
    } else if (step === 1) {
      // Tail-only LLM continuation fills the missing <scene_ill>
      emit('\n<scene_ill>{"location":"文京 · 容妍家餐厅","mood_updates":{"char_r":"强稳架子"},"scene_tags":"pov, dining room"}</scene_ill>', null);
      emit('', 'stop');
    } else {
      // Model returns empty on tail retry -> accepts cleanly without spinning
      emit(step === 2 ? '<now_plot>安静的走廊，雨声敲打着玻璃窗，灯火微亮，夜色静谧。</now_plot>\n<action>\n[Opt1:🚶] 回屋\n</action>' : '', null);
      emit('', 'stop');
    }
    res.write('data: [DONE]\n\n');
    res.end();
  });
});

await new Promise(resolve => mockServer.listen(0, '127.0.0.1', resolve));
const mockPort = mockServer.address().port;

const { initializeWorker } = await import('../src/engine/runtime.js');
initializeWorker({
  dataDir: tmpDir,
  providers: {
    model: { managed: true, baseUrl: `http://127.0.0.1:${mockPort}/v1`, apiKey: 'test-key' },
  },
});
const { initSchema, setSetting } = await import('../src/engine/db.js');
initSchema();
setSetting('llm_model', 'mock-model');
const { callLlmStreamWithAutoContinue } = await import('../src/engine/ai_service.js');

test('callLlmStreamWithAutoContinue auto-fills missing </scene_ill> via tailOnly continuation', async () => {
  mockMode = 'tail';
  mockStep = 0;
  receivedRequests = [];
  const res = await callLlmStreamWithAutoContinue(
    [{ role: 'user', content: '开始剧情' }],
    {
      model: 'mock-model',
      requireClosingTag: '</action>',
      completeCheck: raw => /<\/scene_ill>/i.test(raw),
      maxContinues: 5,
    }
  );
  assert.equal(res.continueCount, 1);
  assert.ok(res.text.includes('</action>'));
  assert.ok(res.text.includes('<scene_ill>'));
  assert.ok(res.text.includes('强稳架子'));
  assert.equal(receivedRequests.length, 2);

  mockStep = 2;
  receivedRequests = [];
  const res2 = await callLlmStreamWithAutoContinue(
    [{ role: 'user', content: '开始剧情2' }],
    {
      model: 'mock-model',
      requireClosingTag: '</action>',
      completeCheck: raw => /<\/scene_ill>/i.test(raw),
      maxContinues: 5,
    }
  );
  assert.equal(res2.continueCount, 1);
  assert.ok(res2.text.includes('</action>'));
  assert.equal(receivedRequests.length, 2);
});

test('0-output PROHIBITED_CONTENT stops immediately without retrying, while mid-cut still continues', async () => {
  mockMode = 'prohibited_zero';
  mockStep = 0;
  receivedRequests = [];
  await assert.rejects(
    () =>
      callLlmStreamWithAutoContinue([{ role: 'user', content: '敏感测试' }], {
        model: 'mock-model',
        requireClosingTag: '',
        maxContinues: 10,
      }),
    /PROHIBITED_CONTENT/i
  );
  assert.equal(receivedRequests.length, 1, 'should stop immediately with zero retries on 0-output PROHIBITED_CONTENT');

  mockMode = 'prohibited_mid';
  mockStep = 0;
  receivedRequests = [];
  const stitched = await callLlmStreamWithAutoContinue([{ role: 'user', content: '半途被拦测试' }], {
    model: 'mock-model',
    requireClosingTag: '</action>',
    maxContinues: 5,
  });
  assert.equal(receivedRequests.length, 2);
  assert.ok(stitched.text.includes('</action>'));
});

test('0-output thinking-only retry surfaces failure reason in status and respects caller abort', async () => {
  mockMode = 'thinking_only_then_ok';
  mockStep = 0;
  receivedRequests = [];
  const statuses = [];
  const res = await callLlmStreamWithAutoContinue([{ role: 'user', content: '思考测试' }], {
    model: 'mock-model',
    requireClosingTag: '',
    maxContinues: 10,
    onUpdate: u => {
      if (u?.status) statuses.push(u.status);
    },
  });
  assert.equal(res.text, '完整回复正文。');
  assert.equal(receivedRequests.length, 2);
  assert.ok(
    statuses.some(s => s.includes('第 1/10 次') && s.includes('仅输出思考')),
    `expected retry status to include reasoning-only reason, got: ${JSON.stringify(statuses)}`
  );

  // Aborting signal immediately cancels cleanly
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () =>
      callLlmStreamWithAutoContinue([{ role: 'user', content: '中止测试' }], {
        model: 'mock-model',
        requireClosingTag: '',
        signal: ac.signal,
      }),
    err => Boolean(err?.aborted) || err?.name === 'AbortError'
  );
});

test.after(() => {
  mockServer.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
