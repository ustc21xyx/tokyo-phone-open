import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const workerEntry = fileURLToPath(new URL('../src/engine/worker.js', import.meta.url));

test('Regenerating/resending a LINE message while reply is still in-flight never saves duplicate user or AI bubbles', async t => {
  let callIndex = 0;
  let releaseFirstCall;
  const firstCallGate = new Promise(resolve => {
    releaseFirstCall = resolve;
  });
  let firstCallStartedResolve;
  const firstCallStarted = new Promise(resolve => {
    firstCallStartedResolve = resolve;
  });

  const fakeLlm = createServer(async (req, res) => {
    for await (const _chunk of req) {
      // consume body
    }
    const idx = ++callIndex;
    if (idx === 1) {
      firstCallStartedResolve();
      await firstCallGate;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                messages: [`来自第${idx}次请求的回复`],
                mood: '开心',
              }),
            },
          },
        ],
      })
    );
  });
  await new Promise(resolve => fakeLlm.listen(0, '127.0.0.1', resolve));
  const llmPort = fakeLlm.address().port;

  const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-line-resend-test-'));
  const internalToken = 'test-internal-token-resend';
  const child = fork(workerEntry, [], {
    cwd: directory,
    env: { PATH: process.env.PATH, LANG: process.env.LANG || 'C.UTF-8' },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });

  const enginePort = await new Promise((resolve, reject) => {
    child.on('message', msg => {
      if (msg?.type === 'ready') resolve(msg.port);
      if (msg?.type === 'failed') reject(new Error(msg.name));
    });
    child.send({
      type: 'initialize',
      dataDir: directory,
      internalToken,
      providers: {
        model: {
          managed: true,
          baseUrl: `http://127.0.0.1:${llmPort}/v1`,
          apiKey: 'test-key',
          model: 'gpt-test',
          proModel: 'gpt-test',
        },
      },
    });
  });

  t.after(async () => {
    releaseFirstCall();
    child.kill('SIGKILL');
    await new Promise(resolve => child.once('exit', resolve));
    fakeLlm.closeAllConnections?.();
    await new Promise(resolve => fakeLlm.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${enginePort}`;
  const headers = {
    'Content-Type': 'application/json',
    'x-app-token': internalToken,
  };

  await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ llm_model: 'gpt-test', pro_profile_model: 'gpt-test' }),
  });

  const createRes = await fetch(`${base}/api/characters`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: '测试女友',
      age: 23,
      source: 'custom',
      line_unlocked: true,
      is_enabled: true,
    }),
  }).then(r => r.json());
  const charId = createRes.character?.id || createRes.id;
  assert.ok(charId, `expected character id, got ${JSON.stringify(createRes)}`);

  // 1) Fire first send with client_msg_id "pending_111" (stays in-flight waiting on firstCallGate)
  const req1Promise = fetch(`${base}/api/line/${charId}/send`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      channel: 'line',
      messages: [{ client_msg_id: 'pending_111', content: '晚上一起吃拉面吗' }],
    }),
  }).then(r => r.json());

  await firstCallStarted;

  // 2) While Request 1 is still replying, user clicks "以此条重新回复":
  //    Client calls DELETE /api/line/messages/pending_111?cascade=1, then sends carried pending_111 + new pending_222!
  const delRes = await fetch(`${base}/api/line/messages/pending_111?cascade=1`, {
    method: 'DELETE',
    headers,
  }).then(r => r.json());
  assert.equal(delRes.ok, true);
  assert.equal(delRes.deleted, 1);

  const req2Res = await fetch(`${base}/api/line/${charId}/send`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      channel: 'line',
      messages: [
        { client_msg_id: 'pending_111', content: '晚上一起吃拉面吗' },
        { client_msg_id: 'pending_222', content: '晚上一起吃拉面吗' },
      ],
    }),
  }).then(r => r.json());

  releaseFirstCall();
  const req1Res = await req1Promise;
  assert.equal(req1Res.interrupted, true);
  assert.equal(req2Res.ok, true);
  assert.equal(req2Res.user_messages.length, 1);
  assert.equal(req2Res.ai_messages.length, 1);
  assert.equal(req2Res.ai_messages[0].content, '来自第2次请求的回复');

  const histRes = await fetch(`${base}/api/line/${charId}/messages`, { headers }).then(r => r.json());
  const rows = histRes.messages;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].sender, 'user');
  assert.equal(rows[0].content, '晚上一起吃拉面吗');
  assert.equal(rows[1].sender, 'ai');
  assert.equal(rows[1].content, '来自第2次请求的回复');
});
