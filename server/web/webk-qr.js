'use strict';

const { randomBytes, randomInt, createHash } = require('node:crypto');
const digest = token => createHash('sha256').update(token).digest('hex');
const validId = value => typeof value === 'string' && /^[a-f0-9]{48}$/.test(value);
const validSecret = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

module.exports = function registerQr(app, { q, rateOk, authMiddleware, issueWebKSession, isBanned }) {
  let schema;
  const ready = () => schema ||= q(`CREATE TABLE IF NOT EXISTS webk_login_requests (
    id CHAR(48) PRIMARY KEY, reader_hash CHAR(64) NOT NULL, confirmation CHAR(6) NOT NULL,
    approved_by VARCHAR(64), expires_at BIGINT NOT NULL, used TINYINT NOT NULL DEFAULT 0,
    INDEX webk_login_expiry (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=ascii`).catch(error => {schema = undefined; throw error;});
  const wrap = action => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { await ready(); await action(req,res); }
    catch (error) { console.error('webk-qr:',error.code || error.message); res.sendStatus(503); }
  };

  app.post('/api/webk/qr/start', wrap(async (req,res) => {
    if (!rateOk('webk-qr-start:' + req.ip,10,60_000)) return res.sendStatus(429);
    const id = randomBytes(24).toString('hex');
    const reader = randomBytes(32).toString('hex');
    const confirmation = String(randomInt(100000,1000000));
    const expires = Date.now() + 120_000;
    await q('DELETE FROM webk_login_requests WHERE expires_at<=? LIMIT 100', [Date.now()]);
    await q('INSERT INTO webk_login_requests (id,reader_hash,confirmation,expires_at) VALUES (?,?,?,?)', [id,digest(reader),confirmation,expires]);
    res.json({success:true,id,reader,confirmation,expires});
  }));

  app.post('/api/webk/qr/check', wrap(async (req,res) => {
    const {id,reader} = req.body || {};
    if (!validId(id) || !validSecret(reader)) return res.sendStatus(400);
    if (!rateOk('webk-qr-check:' + req.ip,90,60_000)) return res.sendStatus(429);
    const hash = digest(reader), now = Date.now();
    const [row] = await q(`SELECT approved_by FROM webk_login_requests
      WHERE id=? AND reader_hash=? AND used=0 AND expires_at>?`, [id,hash,now]);
    if (!row) return res.json({success:true,expired:true});
    if (!row.approved_by) return res.json({success:true,pending:true});
    const claim = await q(`UPDATE webk_login_requests SET used=1
      WHERE id=? AND reader_hash=? AND approved_by=? AND expires_at>? AND used=0`, [id,hash,row.approved_by,Date.now()]);
    if (!claim.affectedRows) return res.json({success:true,expired:true});
    const session = await issueWebKSession(row.approved_by);
    if (!session) return res.sendStatus(403);
    res.json({success:true,...session});
  }));

  app.post('/api/webk/qr/approve', authMiddleware, wrap(async (req,res) => {
    const {id,confirmation} = req.body || {};
    const origin = req.get('Origin');
    if (!origin || new URL(origin).host !== req.get('Host') || !req.is('application/json') || isBanned(req.user)) return res.sendStatus(403);
    if (!validId(id) || typeof confirmation !== 'string' || !/^\d{6}$/.test(confirmation)) return res.sendStatus(400);
    if (!rateOk('webk-qr-approve:' + req.user.id,10,60_000)) return res.sendStatus(429);
    const result = await q(`UPDATE webk_login_requests SET approved_by=?
      WHERE id=? AND confirmation=? AND expires_at>? AND approved_by IS NULL AND used=0`, [req.user.id,id,confirmation,Date.now()]);
    if (!result.affectedRows) return res.status(409).json({success:false,error:'The code was incorrect, expired, or already used.'});
    res.json({success:true});
  }));

  app.get('/game/new/approve', (req,res) => {
    const id = req.query.id;
    if (!validId(id)) return res.sendStatus(404);
    res.set('Cache-Control','no-store').set('Referrer-Policy','no-referrer').type('html').send(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Approve Black Board sign-in</title><style>
body{font:16px system-ui;max-width:27rem;margin:12vh auto;padding:0 20px;color:#242128} img{width:72px;height:72px}
form{display:grid;gap:12px}input,button{font:inherit;padding:12px}a{color:#563bb0}
</style><main><img src="/cdn/logo-icon.png" alt="Black Board"><h1>Approve Black Board sign-in</h1>
<p>Approve only if the QR code is on a device you’re signing in to. Enter the six digits shown on that device.</p>
<form><label for="confirmation">Code on your other device</label><input id="confirmation" inputmode="numeric" required pattern="[0-9]{6}" maxlength="6"><button>Approve sign-in</button></form>
<p id="status" role="status"></p><p>On this phone, first sign in to <a href="/game" target="_blank" rel="noopener">Black Board</a> if needed.</p></main>
<script>
document.querySelector('form').onsubmit=async function(event){event.preventDefault();const button=this.querySelector('button');button.disabled=true;
const status=document.getElementById('status');try{const response=await fetch('/api/webk/qr/approve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:'${id}',confirmation:document.getElementById('confirmation').value})});
if(response.ok){status.textContent='Sign-in approved. You can close this page.';this.remove();return;}
status.textContent=response.status===401?'Sign in to Black Board on this phone, then return here.':response.status===409?'Check the code or scan a fresh QR code.':'Could not approve sign-in.';
}catch{status.textContent='Connection lost. Try again.';}button.disabled=false;};
</script></html>`);
  });
};
