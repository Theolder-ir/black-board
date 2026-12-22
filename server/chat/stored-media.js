'use strict';

const { storageFull } = require('./media');
const FILE = /^chat-([a-f0-9]{32})\.(jpg|png|webp|gif|webm|ogg|m4a)$/;

function storedChatMedia(app, {q, store}) {
  let schema, retryAt = 0, fails = 0, warnAt = 0;
  /* همان الگوی friend-stories: خطای اسکیما نباید در هر درخواست یک CREATE TABLE تازه بفرستد. */
  function ready() {
    if (schema) return schema;
    const now = Date.now();
    if (retryAt && now < retryAt) return Promise.reject(Object.assign(new Error('Media store unavailable'), { code: 'ER_STORED_MEDIA_BACKOFF' }));
    schema = q(`CREATE TABLE IF NOT EXISTS stored_chat_media (
      filename VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
      bytes MEDIUMBLOB NOT NULL
    ) ENGINE=InnoDB`).then(result => { retryAt = 0; fails = 0; return result; }).catch(error => {
      schema = undefined;
      const wait = Math.min(5 * 60_000, 30_000 * Math.pow(2, Math.min(fails, 4)));
      fails++;
      retryAt = Date.now() + wait;
      if (Date.now() - warnAt >= 60_000) {
        warnAt = Date.now();
        console.warn('stored_chat_media schema unavailable; retry in ' + Math.round(wait / 1000) + 's:', error.code || error.message);
      }
      throw error;
    });
    return schema;
  }

  app.get(/^\/uploads\/(chat-[a-f0-9]{32}\.(jpg|png|webp|gif|webm|ogg|m4a))$/, async (req, res) => {
    try {
      await ready();
      const [file] = await q('SELECT bytes FROM stored_chat_media WHERE filename=?',[req.params[0]]);
      if (!file) return res.sendStatus(404);
      const type = {webm:'audio/webm', ogg:'audio/ogg', m4a:'audio/mp4'}[req.params[1]] || '.' + req.params[1];
      res.type(type).set('Cache-Control','public, max-age=31536000, immutable').send(file.bytes);
    } catch (error) {
      console.error('stored chat media:',error.code || error.name);
      res.sendStatus(503);
    }
  });

  return {
    async put(bytes, filename, folder) {
      try { return await store(bytes,filename,folder); }
      catch (error) {
        if (!storageFull(error)) throw error;
        const name = 'chat-' + filename;
        if (!FILE.test(name)) throw error;
        await ready();
        await q('INSERT IGNORE INTO stored_chat_media (filename,bytes) VALUES (?,?)',[name,bytes]);
        return '/uploads/' + name;
      }
    },
    remove(url) {
      const name = url.slice('/uploads/'.length).split('?')[0];
      if (url.startsWith('/uploads/') && FILE.test(name)) {
        return ready().then(() => q('DELETE FROM stored_chat_media WHERE filename=?',[name]));
      }
    }
  };
}

module.exports = {storedChatMedia};
