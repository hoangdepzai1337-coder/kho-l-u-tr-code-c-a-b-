const express = require('express');
const crypto = require('crypto');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

const {
  DISCORD_CLIENT_ID = '1576589365386158311',
  DISCORD_CLIENT_SECRET = 'sCVfjTGvmoGRRmiAASQg3etnQyhFUCSJ',
  DISCORD_REDIRECT_URI = 'http://localhost:3000/auth/callback',
  ALLOWED_DISCORD_ID = '1345604281687867472',
  ADMIN_PASSCODE = '100712',
  SESSION_SECRET = 'hoang137-change-this-secret-key-in-vercel-env'
} = process.env;

const failedAttempts = new Map();

function isHttps(req) {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

function cookieOpts(req, maxAgeMs) {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps(req),
    maxAge: maxAgeMs
  };
}

function parseCookies(req) {
  const list = {};
  const rc = req.headers.cookie;
  if (!rc) return list;
  rc.split(';').forEach((c) => {
    const parts = c.split('=');
    const key = parts.shift().trim();
    const val = decodeURIComponent(parts.join('='));
    list[key] = val;
  });
  return list;
}

function signPayload(obj) {
  const payload = Buffer.from(JSON.stringify(obj)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.exp && Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

function safeCompareText(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function decodeBadges(flags = 0, premiumType = 0) {
  const map = [
    [1 << 0, 'Discord Staff'],
    [1 << 1, 'Partner'],
    [1 << 2, 'HypeSquad Events'],
    [1 << 3, 'Bug Hunter'],
    [1 << 6, 'HypeSquad Bravery'],
    [1 << 7, 'HypeSquad Brilliance'],
    [1 << 8, 'HypeSquad Balance'],
    [1 << 9, 'Early Supporter'],
    [1 << 14, 'Bug Hunter Lv2'],
    [1 << 17, 'Verified Bot Dev'],
    [1 << 22, 'Active Developer']
  ];
  const badges = map.filter(([bit]) => (flags & bit) === bit).map(([, label]) => label);
  if (premiumType > 0) badges.push('Discord Nitro');
  return badges;
}

function getDefaultConfig() {
  return {
    bioText: 'Digital builder, UI perfectionist & code crafter // 1337',
    profileEffect: 'sakura',
    customEffectUrl: '',
    useLanyard: true
  };
}

// BƯỚC 1: Xác thực mật khẩu quản trị viên (mặc định 100712)
app.post('/auth/admin', (req, res) => {
  const ip = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
  const record = failedAttempts.get(ip) || { count: 0, lockedUntil: 0 };

  if (Date.now() < record.lockedUntil) {
    return res.status(429).json({ ok: false, message: 'Nhập sai quá nhiều lần. Vui lòng đợi 5 phút.' });
  }

  const passcode = String(req.body?.passcode || '').trim();
  if (!safeCompareText(passcode, ADMIN_PASSCODE)) {
    record.count += 1;
    if (record.count >= 5) {
      record.lockedUntil = Date.now() + 5 * 60 * 1000;
      record.count = 0;
    }
    failedAttempts.set(ip, record);
    return res.status(401).json({ ok: false, message: 'Sai mật khẩu quản trị viên!' });
  }

  failedAttempts.delete(ip);
  const adminToken = signPayload({ adminOk: true, exp: Date.now() + 15 * 60 * 1000 });
  res.cookie('admin_gate', adminToken, cookieOpts(req, 15 * 60 * 1000));
  res.json({ ok: true });
});

// BƯỚC 2: Chỉ cho phép gọi Discord OAuth2 nếu đã vượt qua mật khẩu quản trị
app.get('/auth/discord', (req, res) => {
  const cookies = parseCookies(req);
  const admin = verifyToken(cookies.admin_gate);
  if (!admin || !admin.adminOk) {
    return res.redirect('/?error=admin_required');
  }

  if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) {
    return res.redirect('/?error=missing_discord_env');
  }

  const state = crypto.randomBytes(16).toString('hex');
  res.cookie('oauth_state', state, cookieOpts(req, 5 * 60 * 1000));

  const params = new URLSearchParams({
    client_id: DISCORD_CLIENT_ID,
    redirect_uri: DISCORD_REDIRECT_URI,
    response_type: 'code',
    scope: 'identify connections',
    state,
    prompt: 'consent'
  });

  res.redirect(`https://discord.com/oauth2/authorize?${params.toString()}`);
});

// BƯỚC 3: Callback từ Discord
app.get('/auth/callback', async (req, res) => {
  const { code, state } = req.query;
  const cookies = parseCookies(req);

  const admin = verifyToken(cookies.admin_gate);
  if (!admin || !admin.adminOk) {
    return res.redirect('/?error=admin_required');
  }

  if (!code || !state || state !== cookies.oauth_state) {
    return res.redirect('/?error=invalid_state');
  }
  res.clearCookie('oauth_state', { path: '/' });

  if (!ALLOWED_DISCORD_ID) {
    return res.redirect('/?error=missing_allowed_id');
  }

  try {
    const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        client_secret: DISCORD_CLIENT_SECRET,
        grant_type: 'authorization_code',
        code,
        redirect_uri: DISCORD_REDIRECT_URI
      })
    });

    if (!tokenRes.ok) return res.redirect('/?error=token_failed');
    const tokenData = await tokenRes.json();

    const userRes = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    if (!userRes.ok) return res.redirect('/?error=user_failed');
    const user = await userRes.json();

    // Chỉ đúng Discord ID của bạn mới được vào
    if (user.id !== ALLOWED_DISCORD_ID) {
      const deniedToken = signPayload({
        denied: true,
        username: user.username,
        id: user.id,
        exp: Date.now() + 10 * 60 * 1000
      });
      res.cookie('bio_session', deniedToken, cookieOpts(req, 10 * 60 * 1000));
      return res.redirect('/?error=unauthorized_user');
    }

    let connections = [];
    const connRes = await fetch('https://discord.com/api/users/@me/connections', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    if (connRes.ok) {
      const rawConns = await connRes.json();
      connections = rawConns
        .filter((c) => c.visibility === 1)
        .map((c) => ({ type: c.type, name: c.name }));
    }

    const sessionToken = signPayload({
      authorized: true,
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
      profile: {
        id: user.id,
        username: user.username,
        globalName: user.global_name || user.username,
        avatar: user.avatar,
        banner: user.banner,
        accentColor: user.accent_color,
        avatarDecoration: user.avatar_decoration_data || null,
        primaryGuild: user.primary_guild || null,
        badges: decodeBadges(user.public_flags || user.flags || 0, user.premium_type || 0),
        connections
      }
    });

    res.cookie('bio_session', sessionToken, cookieOpts(req, 7 * 24 * 60 * 60 * 1000));
    res.redirect('/');
  } catch (err) {
    console.error(err);
    res.redirect('/?error=server_error');
  }
});

// Kiểm tra trạng thái đăng nhập
app.get('/api/me', (req, res) => {
  const cookies = parseCookies(req);
  const admin = verifyToken(cookies.admin_gate);
  const session = verifyToken(cookies.bio_session);
  const savedConfig = verifyToken(cookies.bio_config);

  const adminUnlocked = Boolean(admin && admin.adminOk);

  if (!session) {
    return res.status(401).json({ authenticated: false, adminUnlocked });
  }
  if (session.denied) {
    return res.status(403).json({
      authenticated: false,
      adminUnlocked,
      denied: true,
      username: session.username,
      id: session.id
    });
  }

  res.json({
    authenticated: true,
    adminUnlocked: true,
    profile: session.profile,
    config: savedConfig || getDefaultConfig()
  });
});

// Lưu tùy chỉnh About Me & Profile Effect vào cookie đã ký (chạy mượt trên Vercel không lỗi read-only)
app.post('/api/config', (req, res) => {
  const cookies = parseCookies(req);
  const session = verifyToken(cookies.bio_session);

  if (!session || !session.authorized || session.profile.id !== ALLOWED_DISCORD_ID) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const prev = verifyToken(cookies.bio_config) || getDefaultConfig();
  const updated = {
    bioText: String(req.body?.bioText ?? prev.bioText).slice(0, 190),
    profileEffect: ['none', 'sakura', 'cyber-rain', 'sparks', 'custom'].includes(req.body?.profileEffect)
      ? req.body.profileEffect
      : prev.profileEffect,
    customEffectUrl: String(req.body?.customEffectUrl ?? prev.customEffectUrl).slice(0, 400),
    useLanyard: Boolean(req.body?.useLanyard ?? prev.useLanyard)
  };

  const configToken = signPayload({ ...updated, exp: Date.now() + 365 * 24 * 60 * 60 * 1000 });
  res.cookie('bio_config', configToken, cookieOpts(req, 365 * 24 * 60 * 60 * 1000));
  res.json({ ok: true, config: updated });
});

app.post('/auth/logout', (req, res) => {
  res.clearCookie('bio_session', { path: '/' });
  res.clearCookie('admin_gate', { path: '/' });
  res.json({ ok: true });
});

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log(`BIO HOANG137 running at http://localhost:${PORT}`));
}

module.exports = app;
