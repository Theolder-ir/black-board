'use strict';

const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { promisify } = require('node:util');
const { brotliCompress, gzip, constants } = require('node:zlib');
const br = promisify(brotliCompress), gz = promisify(gzip);
const PATHS = ['/client.js', '/style.css', '/assets/chat/history.js', '/assets/chat/lists.js', '/assets/chat/image-tools.js',
  '/assets/chat/media.css', '/assets/chat/media.js', '/assets/chat/upload-parts.js', '/assets/chat/live-audio.js', '/assets/chat/room-voice.css', '/assets/chat/room-voice.js',
  '/assets/chat/telegram.css', '/assets/chat/interactions.js', '/assets/chat/staff-room.js', '/assets/chat/friend-stories.js',
  '/assets/game/shop.js', '/assets/game/match-offers.js', '/assets/game/surfaces.css',
  '/assets/game/navigation.js', '/assets/game/navigation.css', '/assets/game/nav-click.mp3',
  '/assets/game/style-base.css', '/assets/game/style-chat.css', '/assets/game/style-profile.css', '/assets/game/style-extra.css',
  '/assets/game/client-core.js', '/assets/game/client-chat.js', '/assets/game/client-profile.js', '/assets/game/client-store.js', '/assets/game/client-games.js'];

function registerWebAssets(app, root, version) {
  const cache = new Map();
  app.get(PATHS, async (req, res, next) => {
    const name = req.path.toLowerCase().slice(1);
    let entry = cache.get(name);
    if (!entry) {
      entry = readFile(join(root, 'public', name)).catch(err => {
        if (err.code === 'ENOENT' && !name.includes('/')) return readFile(join(root, name));
        throw err;
      }).then(body => ({ body, tag: `W/"${createHash('sha256').update(body).digest('hex').slice(0, 24)}"`, encodings: new Map() }));
      cache.set(name, entry);
    }
    try {
      const { body, tag, encodings } = await entry;
      const encoding = req.acceptsEncodings('br', 'gzip', 'identity');
      res.vary('Accept-Encoding');
      if (!encoding) return res.sendStatus(406);
      const isAudio = /\.(?:mp3|ogg|wav)$/i.test(name);
      res.set('ETag', tag).set('Cache-Control', isAudio
        ? 'public, max-age=604800'
        : (req.query.v === version ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate'));
      if (req.fresh) return res.status(304).end();
      let data = body;
      if (encoding !== 'identity' && !isAudio) {
        if (!encodings.has(encoding)) {
          const job = encoding === 'br' ? br(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }) : gz(body);
          encodings.set(encoding, job.catch(err => { encodings.delete(encoding); throw err; }));
        }
        data = await encodings.get(encoding);
        res.set('Content-Encoding', encoding);
      }
      res.set('Content-Type', isAudio ? (name.endsWith('.mp3') ? 'audio/mpeg' : name.endsWith('.ogg') ? 'audio/ogg' : 'audio/wav')
        : (name.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8'));
      res.set('Content-Length', String(data.length)).end(data);
    } catch (err) {
      cache.delete(name);
      if (err.code === 'ENOENT') return next();
      next(err);
    }
  });
}

module.exports = { registerWebAssets };
