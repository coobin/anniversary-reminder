'use strict';

const crypto = require('crypto');

function parseCookies(header = '') {
  return header.split(';').reduce((cookies, item) => {
    const index = item.indexOf('=');
    if (index < 1) return cookies;
    const key = item.slice(0, index).trim();
    const value = item.slice(index + 1).trim();
    try { cookies[key] = decodeURIComponent(value); } catch { cookies[key] = value; }
    return cookies;
  }, {});
}

function encode(value) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function sign(payload, secret) { return crypto.createHmac('sha256', secret).update(payload).digest('base64url'); }
function makeToken(value, secret) {
  const payload = encode(value);
  return `${payload}.${sign(payload, secret)}`;
}
function readToken(token, secret, now = Date.now()) {
  if (!token || !secret) return null;
  const [payload, signature, extra] = String(token).split('.');
  if (!payload || !signature || extra) return null;
  const expected = sign(payload, secret);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return null;
  try {
    const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return value.exp && value.exp * 1000 > now ? value : null;
  } catch { return null; }
}

function cookie(name, value, maxAge, secure = true) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.max(0, Math.floor(maxAge))}`];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function safeReturnTo(value) {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : '/';
}

function requestOrigin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || (req.socket.encrypted ? 'https' : 'http');
  const host = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim() || req.headers.host;
  return host ? `${proto}://${host}` : '';
}

function chooseCallbackUrl(req, callbackUrls) {
  const origin = requestOrigin(req);
  return callbackUrls.find(candidate => {
    try { return new URL(candidate).origin === origin; } catch { return false; }
  }) || callbackUrls[0];
}

function createAuth(settings) {
  const sessionCookie = 'anniversary_session';
  const flowCookie = 'anniversary_oidc_flow';
  let clientPromise;

  function configured() {
    if (!settings.enabled) return Boolean(settings.sessionSecret);
    return Boolean(settings.issuer && settings.clientId && settings.clientSecret && settings.sessionSecret && settings.callbackUrls.length);
  }

  async function client() {
    if (!clientPromise) {
      clientPromise = import('openid-client').then(oidc => oidc.discovery(
        new URL(settings.issuer), settings.clientId,
        { client_secret: settings.clientSecret }, oidc.ClientSecretBasic(settings.clientSecret),
      ));
    }
    return clientPromise;
  }

  function currentUser(req) {
    if (!settings.enabled) {
      return settings.devUserUid ? { sub: settings.devUserUid, username: settings.devUserUid, local: true, csrf: 'local' } : null;
    }
    return readToken(parseCookies(req.headers.cookie)[sessionCookie], settings.sessionSecret);
  }

  async function begin(req, res, url) {
    const oidc = await import('openid-client');
    const callbackUrl = chooseCallbackUrl(req, settings.callbackUrls);
    if (!callbackUrl) throw new Error('OIDC_CALLBACK_URLS 未配置');
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const challenge = await oidc.calculatePKCECodeChallenge(verifier);
    const flow = makeToken({ verifier, state, nonce, callbackUrl, next: safeReturnTo(url.searchParams.get('next')), exp: Math.floor(Date.now() / 1000) + 600 }, settings.sessionSecret);
    const authorizationUrl = oidc.buildAuthorizationUrl(await client(), {
      redirect_uri: callbackUrl, scope: settings.scopes, code_challenge: challenge, code_challenge_method: 'S256', state, nonce,
    });
    const secure = new URL(callbackUrl).protocol === 'https:';
    res.writeHead(302, { Location: authorizationUrl.href, 'Set-Cookie': cookie(flowCookie, flow, 600, secure) });
    res.end();
  }

  async function callback(req, res, url) {
    const flow = readToken(parseCookies(req.headers.cookie)[flowCookie], settings.sessionSecret);
    if (!flow || !settings.callbackUrls.includes(flow.callbackUrl)) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('登录状态已失效，请重新登录。');
    }
    const oidc = await import('openid-client');
    const callback = new URL(flow.callbackUrl);
    callback.search = url.search;
    const tokens = await oidc.authorizationCodeGrant(await client(), callback, {
      pkceCodeVerifier: flow.verifier, expectedState: flow.state, expectedNonce: flow.nonce, idTokenExpected: true,
    });
    const claims = tokens.claims() || {};
    let profile = claims;
    if (tokens.access_token && claims.sub) {
      try { profile = { ...claims, ...await oidc.fetchUserInfo(await client(), tokens.access_token, claims.sub) }; } catch { /* ID token claims are sufficient. */ }
    }
    const user = {
      sub: profile.sub,
      username: profile.preferred_username || profile.username || profile.email || profile.sub,
      email: profile.email || '',
      name: profile.name || profile.preferred_username || profile.email || profile.sub,
      groups: Array.isArray(profile.groups) ? profile.groups : [],
      csrf: crypto.randomBytes(18).toString('base64url'),
      exp: Math.floor(Date.now() / 1000) + settings.sessionMaxAgeSeconds,
    };
    const secure = new URL(flow.callbackUrl).protocol === 'https:';
    res.writeHead(302, {
      Location: safeReturnTo(flow.next),
      'Set-Cookie': [
        cookie(sessionCookie, makeToken(user, settings.sessionSecret), settings.sessionMaxAgeSeconds, secure),
        cookie(flowCookie, '', 0, secure),
      ],
    });
    res.end();
  }

  function logout(req, res) {
    const callbackUrl = chooseCallbackUrl(req, settings.callbackUrls) || 'https://localhost/';
    const secure = new URL(callbackUrl).protocol === 'https:';
    res.writeHead(302, { Location: settings.logoutUrl || '/', 'Set-Cookie': cookie(sessionCookie, '', 0, secure) });
    res.end();
  }

  return { configured, currentUser, begin, callback, logout };
}

module.exports = { createAuth, makeToken, readToken, safeReturnTo };
