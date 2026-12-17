import { OAuth2Client } from 'google-auth-library';
import { digest, equal } from './keys.js';

export function googleIdentity({ clientId, clientSecret, redirectUri }) {
  const client = new OAuth2Client(clientId, clientSecret, redirectUri);

  async function verify(idToken, nonce) {
    const ticket = await client.verifyIdToken({ idToken, audience: clientId });
    const claims = ticket.getPayload();
    if (!claims?.sub || claims.email_verified !== true || !claims.email ||
        !equal(claims.nonce, nonce)) {
      throw new Error('Google returned an invalid account identity');
    }
    const email = claims.email.trim().toLowerCase();
    return { sub: claims.sub, email, name: (claims.name || email).slice(0, 256) };
  }

  return {
    clientId,
    browserEnabled: Boolean(clientSecret),
    url({ state, nonce, verifier }) {
      return client.generateAuthUrl({
        scope: ['openid', 'email', 'profile'],
        access_type: 'online',
        prompt: 'select_account',
        state,
        nonce,
        code_challenge: digest(verifier),
        code_challenge_method: 'S256',
      });
    },
    async exchange(code, verifier, nonce) {
      const { tokens } = await client.getToken({ code, codeVerifier: verifier, redirect_uri: redirectUri });
      if (!tokens.id_token) throw new Error('Missing Google identity token');
      return verify(tokens.id_token, nonce);
    },
    verify,
  };
}
