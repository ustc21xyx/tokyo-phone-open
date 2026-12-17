import { getSetting } from './db.js';

// Defaults formerly supplied by the clients. A deliberately blank field stays
// blank in settings (and in saves); only missing or malformed fields fall back.
const DEFAULT_PROFILE = { name: '你', ward: '港区 / 涩谷', bio: '' };
const fields = Object.keys(DEFAULT_PROFILE);
const text = value => typeof value === 'string' ? value.trim() : '';

export function resolveUserProfile(raw) {
  return Object.fromEntries(fields.map(key => [
    key, typeof raw?.[key] === 'string' ? raw[key].trim() : DEFAULT_PROFILE[key],
  ]));
}

export function validatedUserProfile(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      fields.some(key => Object.hasOwn(raw, key) && typeof raw[key] !== 'string')) {
    throw new RangeError('个人档案应包含文本格式的称呼、街区和简介');
  }
  return resolveUserProfile(raw);
}

// A world blueprint is a partial edit, not a settings form. Empty name/ward
// placeholders do not erase an existing identity. An empty biography can clear it.
export function profileFromWorldEdit(edit) {
  const current = resolveUserProfile(getSetting('user_profile'));
  return {
    name: text(edit.name) || current.name,
    ward: text(edit.ward) || current.ward,
    bio: typeof edit.bio === 'string' ? edit.bio.trim() : current.bio,
  };
}

export function getUserProfile() {
  const profile = resolveUserProfile(getSetting('user_profile'));
  return { ...profile, name: profile.name || DEFAULT_PROFILE.name };
}

export function describeUser({ name, ward, bio }) {
  const details = [ward && `常驻${ward}`, bio].filter(Boolean).join('，');
  return details ? `${name}（${details}）` : name;
}

// The UI's second-person label is not a name the character should use when
// writing a first-person memory about someone else.
export function userNameInMemory({ name } = getUserProfile()) {
  return [DEFAULT_PROFILE.name, '我', '用户'].includes(name) ? '' : name;
}
