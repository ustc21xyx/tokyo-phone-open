import { lookup } from 'node:dns/promises';
import ipaddr from 'ipaddr.js';
import { Agent, fetch } from 'undici';

function publicAddress(address) {
  return ipaddr.isValid(address) && ipaddr.process(address).range() === 'unicast';
}

export function normalizeModelUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('请输入有效的模型 API 地址');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('模型 API 地址必须是公开的 HTTPS 基础地址');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const localName = !host.includes('.') || /(^|\.)(localhost|local|internal|home\.arpa)$/i.test(host);
  if (ipaddr.isValid(host) ? !publicAddress(host) : localName) {
    throw new Error('模型 API 地址必须指向公网服务');
  }
  return url.toString().replace(/\/+$/, '');
}

export function normalizeLoopbackModelUrl(raw) {
  const url = URL.parse(raw);
  if (!url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('The owner model API must use an HTTP loopback URL');
  }
  return url.toString().replace(/\/+$/, '');
}

export function publicLookup(resolve = lookup) {
  return (host, options, callback) => {
    resolve(host, { all: true, order: 'verbatim' }).then(addresses => {
      if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) {
        throw new Error('模型 API 域名解析到了非公网地址');
      }
      const scoped = options.family ? addresses.filter(item => item.family === options.family) : addresses;
      if (!scoped.length) throw new Error('模型 API 域名没有可用地址');
      return scoped;
    }).then(scoped => {
      if (options.all) callback(null, scoped);
      else callback(null, scoped[0].address, scoped[0].family);
    }, callback);
  };
}

const dispatcher = new Agent({ connect: { lookup: publicLookup() } });

export function requestModel(provider, endpoint, options = {}) {
  const local = provider.managed === true;
  const base = local ? normalizeLoopbackModelUrl(provider.baseUrl) : normalizeModelUrl(provider.baseUrl);
  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${provider.apiKey}`);
  return fetch(base + endpoint, {
    ...options, headers, dispatcher: local ? undefined : dispatcher, redirect: 'error',
  });
}
