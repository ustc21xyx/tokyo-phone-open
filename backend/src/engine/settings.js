import { atomicWrite, getAllSettings, setSetting } from './db.js';
import { resolveUserProfile, validatedUserProfile } from './user_profile.js';
import { drawingSettings, drawingSettingsPatch } from './drawing-config.js';

export const DEFAULT_SETTINGS = {
  llm_model: '',
  pro_profile_model: '',
  world_agent_model: '',
  llm_idle_timeout_sec: 60,
  llm_temperature: 0.85,
  llm_system_extra: '',
  world_awareness_enabled: true,
  proactive_line_enabled: true,
};

const WRITABLE = [
  ...Object.keys(DEFAULT_SETTINGS),
  'world_origin_clock',
  'memory_compress_auto',
  'memory_compress_every',
  'memory_compress_keep',
  'memory_compress_cooldown_min',
  'offline_compress_auto',
  'offline_compress_every',
  'offline_compress_delay',
  'nai_effort',
  'nai_use_style',
];

export function llmIdleSeconds(value) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 15 ? Math.min(240, seconds) : DEFAULT_SETTINGS.llm_idle_timeout_sec;
}

export function effectiveSettings(raw = getAllSettings()) {
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    llm_idle_timeout_sec: llmIdleSeconds(raw.llm_idle_timeout_sec),
    ...drawingSettings(raw),
    user_profile: resolveUserProfile(raw.user_profile),
  };
}

// Both old and new clients send partial PUTs. Validate the complete change before
// writing anything, and keep the active model and its legacy aliases atomic.
export function saveSettings(body) {
  const raw = getAllSettings();
  const patch = drawingSettingsPatch(raw, body);
  if (Object.hasOwn(body, 'user_profile')) patch.user_profile = validatedUserProfile(body.user_profile);
  for (const key of WRITABLE) {
    if (Object.hasOwn(body, key)) patch[key] = body[key];
  }
  atomicWrite(() => {
    for (const [key, value] of Object.entries(patch)) setSetting(key, value);
  });
  return effectiveSettings({ ...raw, ...patch });
}
