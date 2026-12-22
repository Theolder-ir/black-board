// =============================================
// BlackBoard - Database Initialization (Optimized)
// Run once: node init-db.js
// =============================================
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
// Load secrets from .env (built-in parser; works even if dotenv package missing)
(function loadEnv(){
  const _p=require('path'), _f=require('fs');
  try { require('dotenv').config({ path: _p.join(__dirname,'.env') }); } catch(e){}
  if(!process.env.DB_PASS){
    try{
      const t=_f.readFileSync(_p.join(__dirname,'.env'),'utf8');
      for(let l of t.split(/\r?\n/)){l=l.trim();if(!l||l[0]==='#')continue;const i=l.indexOf('=');if(i<0)continue;const k=l.slice(0,i).trim();let v=l.slice(i+1).trim();if((v[0]==='"'&&v.endsWith('"'))||(v[0]==="'"&&v.endsWith("'")))v=v.slice(1,-1);if(k&&!(k in process.env))process.env[k]=v;}
    }catch(e){}
  }
})();

const DB_CONFIG = {
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER,
  password: process.env.DB_PASS,
  database: process.env.DB_NAME,
  charset: 'utf8mb4'
};

function uuid() {
  return crypto.randomBytes(16).toString('hex');
}

const PROVINCES = [
  'tehran','isfahan','fars','khorasan_razavi','khuzestan','azarbaijan_sharghi','azarbaijan_gharbi',
  'mazandaran','kerman','gilan','sistan_baluchestan','alborz','ardabil','bushehr',
  'chaharmahal_bakhtiari','golestan','hamedan','hormozgan','ilam','kermanshah','kohgiluyeh_boyerahmad',
  'kurdistan','lorestan','markazi','north_khorasan','qazvin','qom','semnan',
  'south_khorasan','yazd','zanjan'
];

// Use shorter VARCHARs to save disk + faster indexes
const TABLES = [
`CREATE TABLE IF NOT EXISTS users (
  id CHAR(32) PRIMARY KEY,
  username VARCHAR(30) UNIQUE NOT NULL,
  phone VARCHAR(11) UNIQUE NOT NULL,
  password VARCHAR(72) NOT NULL,
  role TINYINT NOT NULL DEFAULT 0 COMMENT '0=user,1=support,2=moderator,3=creator',
  staff_code VARCHAR(30) NULL,
  avatar VARCHAR(120) DEFAULT '/cdn/default-avatar.png',
  province VARCHAR(40) DEFAULT 'tehran',
  city VARCHAR(40) DEFAULT 'تهران',
  bio VARCHAR(200) DEFAULT '',
  gender TINYINT DEFAULT 0,
  birth_date DATE NULL,
  coins INT UNSIGNED NOT NULL DEFAULT 100,
  level SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  xp INT UNSIGNED NOT NULL DEFAULT 0,
  wins INT UNSIGNED NOT NULL DEFAULT 0,
  plays INT UNSIGNED NOT NULL DEFAULT 0,
  losses INT UNSIGNED NOT NULL DEFAULT 0,
  guesses INT UNSIGNED NOT NULL DEFAULT 0,
  points INT UNSIGNED NOT NULL DEFAULT 0,
  league TINYINT NOT NULL DEFAULT 0 COMMENT '0=bronze,1=silver,2=gold,3=davinci,4=vangogh,5=picasso',
  flags TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'bit0=verified, bit1=premium, bit2=username_changed, bit3=banned',
  premium_expires BIGINT NULL,
  friend_limit SMALLINT UNSIGNED NOT NULL DEFAULT 50,
  created_at BIGINT NOT NULL,
  last_seen BIGINT NOT NULL,
  ban_reason VARCHAR(200) NULL,
  ban_until BIGINT NULL,
  INDEX idx_points (points DESC),
  INDEX idx_wins (wins DESC),
  INDEX idx_coins (coins DESC),
  INDEX idx_plays (plays DESC),
  INDEX idx_province (province)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS sessions (
  token_hash CHAR(64) PRIMARY KEY,
  user_id CHAR(32) NOT NULL,
  expires_at BIGINT NOT NULL,
  INDEX idx_user (user_id),
  INDEX idx_expires (expires_at)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS friend_requests (
  id CHAR(32) PRIMARY KEY,
  from_user_id CHAR(32) NOT NULL,
  to_user_id CHAR(32) NOT NULL,
  message VARCHAR(200) DEFAULT '',
  is_premium TINYINT NOT NULL DEFAULT 0,
  coins_sent SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  status TINYINT NOT NULL DEFAULT 0 COMMENT '0=pending,1=accepted,2=rejected',
  created_at BIGINT NOT NULL,
  INDEX idx_to_pending (to_user_id, status),
  INDEX idx_pair (from_user_id, to_user_id)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS friends (
  user_id CHAR(32) NOT NULL,
  friend_id CHAR(32) NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, friend_id)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS black_posts (
  id CHAR(32) PRIMARY KEY,
  user_id CHAR(32) NOT NULL,
  title VARCHAR(80) NOT NULL,
  content VARCHAR(500) NOT NULL,
  created_at BIGINT NOT NULL,
  INDEX idx_user_created (user_id, created_at DESC)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS chat_rooms (
  id VARCHAR(40) PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  type TINYINT NOT NULL DEFAULT 0 COMMENT '0=public,1=province',
  province VARCHAR(40) NULL,
  is_open TINYINT NOT NULL DEFAULT 1,
  pinned_message_id CHAR(32) NULL,
  created_at BIGINT NOT NULL,
  INDEX idx_type (type)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS chat_messages (
  id CHAR(32) PRIMARY KEY,
  room_id VARCHAR(40) NOT NULL,
  user_id CHAR(32) NOT NULL,
  username VARCHAR(30) NOT NULL,
  avatar VARCHAR(120) DEFAULT '',
  role TINYINT DEFAULT 0,
  flags TINYINT UNSIGNED DEFAULT 0,
  kind TINYINT NOT NULL DEFAULT 0 COMMENT '0=text,1=sticker,2=image,3=voice',
  content VARCHAR(500) DEFAULT '',
  url VARCHAR(200) DEFAULT '',
  reply_to CHAR(32) NULL,
  edited TINYINT NOT NULL DEFAULT 0,
  deleted TINYINT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  INDEX idx_room_time (room_id, created_at DESC)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS private_messages (
  id CHAR(32) PRIMARY KEY,
  from_user_id CHAR(32) NOT NULL,
  to_user_id CHAR(32) NOT NULL,
  from_username VARCHAR(30) NOT NULL,
  avatar VARCHAR(120) DEFAULT '',
  flags TINYINT UNSIGNED DEFAULT 0,
  kind TINYINT NOT NULL DEFAULT 0,
  content VARCHAR(500) DEFAULT '',
  url VARCHAR(200) DEFAULT '',
  reply_to CHAR(32) NULL,
  is_read TINYINT NOT NULL DEFAULT 0,
  edited TINYINT NOT NULL DEFAULT 0,
  deleted TINYINT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  INDEX idx_pair_time (from_user_id, to_user_id, created_at DESC),
  INDEX idx_unread (to_user_id, is_read)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS reports (
  id CHAR(32) PRIMARY KEY,
  reporter_id CHAR(32) NOT NULL,
  reporter_username VARCHAR(30) NOT NULL,
  target_user_id CHAR(32) NULL,
  target_username VARCHAR(30) NULL,
  target_message_id CHAR(32) NULL,
  target_content VARCHAR(500) NULL,
  type TINYINT NOT NULL COMMENT '0=user,1=message,2=blackpost,3=avatar,4=bio',
  reason TINYINT NOT NULL,
  details VARCHAR(300) DEFAULT '',
  status TINYINT NOT NULL DEFAULT 0 COMMENT '0=pending,1=approved,2=rejected',
  reviewed_by CHAR(32) NULL,
  reviewed_at BIGINT NULL,
  penalty_coins SMALLINT UNSIGNED DEFAULT 0,
  penalty_points SMALLINT UNSIGNED DEFAULT 0,
  staff_reply VARCHAR(300) NULL,
  created_at BIGINT NOT NULL,
  INDEX idx_pending (status, created_at DESC),
  INDEX idx_target (target_user_id)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS notifications (
  id CHAR(32) PRIMARY KEY,
  user_id CHAR(32) NOT NULL,
  type VARCHAR(20) NOT NULL,
  title VARCHAR(100) DEFAULT '',
  message VARCHAR(200) DEFAULT '',
  is_read TINYINT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  INDEX idx_user_time (user_id, created_at DESC)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_id CHAR(32) NOT NULL,
  blocked_id CHAR(32) NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS user_inventory (
  id CHAR(32) PRIMARY KEY,
  user_id CHAR(32) NOT NULL,
  item_id VARCHAR(40) NOT NULL,
  category VARCHAR(20) NOT NULL,
  purchased_at BIGINT NOT NULL,
  expires_at BIGINT NULL,
  INDEX idx_user (user_id)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS announcements (
  id CHAR(32) PRIMARY KEY,
  kind VARCHAR(20) NOT NULL DEFAULT 'info' COMMENT 'info|update|ad|warning',
  title VARCHAR(120) NOT NULL,
  body VARCHAR(500) DEFAULT '',
  created_by VARCHAR(40) DEFAULT '',
  active TINYINT NOT NULL DEFAULT 1,
  created_at BIGINT NOT NULL,
  INDEX idx_active (active, created_at)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS word_pool (
  id INT AUTO_INCREMENT PRIMARY KEY,
  word VARCHAR(50) NOT NULL,
  tier TINYINT NOT NULL DEFAULT 1 COMMENT '1=easy, 2=normal, 3=hard, 4=expert',
  category VARCHAR(30) DEFAULT '',
  enabled TINYINT NOT NULL DEFAULT 1,
  UNIQUE KEY uk_word (word),
  INDEX idx_tier (tier, enabled)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS game_history (
  id CHAR(32) PRIMARY KEY,
  user_id CHAR(32) NOT NULL,
  mode VARCHAR(20) NOT NULL,
  score INT NOT NULL DEFAULT 0,
  won TINYINT NOT NULL DEFAULT 0,
  was_drawer TINYINT NOT NULL DEFAULT 0,
  level_before SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  level_after SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  league_before TINYINT NOT NULL DEFAULT 0,
  league_after TINYINT NOT NULL DEFAULT 0,
  played_at BIGINT NOT NULL,
  INDEX idx_user_played (user_id, played_at DESC)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS chat_mutes (
  user_id CHAR(32) PRIMARY KEY,
  muted_until BIGINT NULL COMMENT 'null = permanent',
  reason VARCHAR(200) DEFAULT '',
  by_code VARCHAR(30) DEFAULT '',
  by_username VARCHAR(30) DEFAULT '',
  created_at BIGINT NOT NULL
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`,

`CREATE TABLE IF NOT EXISTS user_warnings (
  user_id CHAR(32) PRIMARY KEY,
  color VARCHAR(10) NOT NULL DEFAULT 'red' COMMENT 'green|red',
  text VARCHAR(200) NOT NULL DEFAULT '',
  by_code VARCHAR(30) DEFAULT '',
  by_username VARCHAR(30) DEFAULT '',
  created_at BIGINT NOT NULL
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4`
];

// role: 0=user, 1=support, 2=moderator, 3=creator
// league: 0=bronze, 1=silver, 2=gold, 3=davinci, 4=vangogh, 5=picasso
// flags: bit0=verified, bit1=premium, bit2=username_changed

async function main() {
  const conn = await mysql.createConnection(DB_CONFIG);
  console.log('✅ Connected to MySQL');

  // Drop legacy tables first if upgrading - safer to keep them
  for (const sql of TABLES) {
    await conn.query(sql);
  }
  console.log('✅ All tables created');

  // === WIPE ALL ACCOUNTS (full reset as requested) ===
  // Clean all user-related data first (foreign-key cascades)
  console.log('🗑  Wiping all existing accounts...');
  try {
    await conn.execute('DELETE FROM friends');
    await conn.execute('DELETE FROM friend_requests');
    await conn.execute('DELETE FROM black_posts');
    await conn.execute('DELETE FROM chat_messages');
    await conn.execute('DELETE FROM private_messages');
    await conn.execute('DELETE FROM reports');
    await conn.execute('DELETE FROM notifications');
    await conn.execute('DELETE FROM sessions');
    await conn.execute('DELETE FROM user_blocks');
    await conn.execute('DELETE FROM user_inventory');
    try { await conn.execute('DELETE FROM game_history'); } catch {}
    await conn.execute('DELETE FROM users');
    console.log('✅ All accounts wiped');
  } catch (e) {
    console.warn('⚠ Wipe error (non-fatal):', e.message);
  }

  // === STAFF ===
  // CREATORS (سازندگان) — role=3
  //   • Theolder (code=محمد), Nategh (code=ناطق)
  // MODERATORS (ناظرین) — role=2
  //   • MPR (پارسا), Hani (هانیه), Parsa (پارسا)
  // SUPPORTS (پشتیبان‌ها) — role=1
  //   • Moros (رکسانا) ← was moderator, now support per request
  //   • Mamad (محمد), Farzin (فرزین), Hesam (حسام)
  const staff = [
    // === CREATORS (سازندگان) - role=3 ===
    { username:'Theolder', phone:'09000000001', password:'theolder!@#', role:3, code:'محمد',
      bio:'سازنده اصلی بلک بورد', league:5, flags:3, level:50, coins:1000000, points:50000, wins:500, plays:600 },
    { username:'Nategh',   phone:'09000000002', password:'nategh!@#',   role:3, code:'ناطق',
      bio:'هم‌سازنده بلک بورد', league:5, flags:3, level:50, coins:1000000, points:45000, wins:450, plays:550 },

    // === MODERATORS (ناظرین) - role=2 ===
    { username:'MPR',      phone:'09000000010', password:'mod123!@#',   role:2, code:'M1',
      bio:'ناظر اول - پارسا', league:3, flags:1, level:30, coins:50000, points:15000, wins:120, plays:180 },
    { username:'Hani',     phone:'09000000011', password:'mod123!@#',   role:2, code:'M2',
      bio:'ناظر دوم - هانیه', league:3, flags:1, level:28, coins:50000, points:14000, wins:110, plays:170 },
    { username:'Parsa',    phone:'09000000012', password:'mod123!@#',   role:2, code:'M3',
      bio:'ناظر سوم - پارسا', league:2, flags:1, level:25, coins:50000, points:12000, wins:90, plays:150 },

    // === SUPPORTS (پشتیبان‌ها) - role=1 ===
    // Moros first (set-pair with Theolder graphic in profile)
    { username:'Moros',    phone:'09000000003', password:'moros!@#',    role:1, code:'رکسانا',
      bio:'پشتیبان - ست با سازنده', league:2, flags:1, level:25, coins:60000, points:18000, wins:140, plays:200 },
    { username:'Mamad',    phone:'09000000020', password:'sup123!@#',   role:1, code:'S1',
      bio:'پشتیبان اول - محمد', league:1, flags:1, level:15, coins:25000, points:5000, wins:40, plays:80 },
    { username:'Farzin',   phone:'09000000021', password:'sup123!@#',   role:1, code:'S2',
      bio:'پشتیبان دوم - فرزین', league:1, flags:1, level:15, coins:25000, points:5000, wins:40, plays:80 },
    { username:'Hesam',    phone:'09000000022', password:'sup123!@#',   role:1, code:'S3',
      bio:'پشتیبان سوم - حسام', league:1, flags:1, level:15, coins:25000, points:5000, wins:40, plays:80 }
  ];

  for (const s of staff) {
    const [exist] = await conn.execute('SELECT id FROM users WHERE username=? OR phone=?', [s.username, s.phone]);
    if (exist.length) { console.log(`⏭  ${s.username} exists`); continue; }
    const hash = await bcrypt.hash(s.password, 7);
    await conn.execute(
      `INSERT INTO users (id,username,phone,password,role,staff_code,avatar,province,city,bio,coins,level,wins,plays,losses,guesses,points,league,flags,friend_limit,created_at,last_seen)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [uuid(), s.username, s.phone, hash, s.role, s.code, '/cdn/default-avatar.png', 'tehran', 'تهران', s.bio||'',
       s.coins||10000, s.level||10, s.wins||0, s.plays||0, s.losses||0, s.guesses||0, s.points||0,
       s.league||0, s.flags||0, 100, Date.now(), Date.now()]
    );
    const roleLabel = s.role === 3 ? '👑 CREATOR' : s.role === 2 ? '🛡 MODERATOR' : '🎧 SUPPORT';
    console.log(`✅ ${roleLabel} ${s.username} (${s.code}) / ${s.password}`);
  }


  // Top users for leaderboard
  const tops = [
    {username:'AmirSokoot', phone:'09001000001', wins:2150, plays:2800, points:45000, guesses:1900, league:5, flags:3},
    {username:'Asal',       phone:'09001000002', wins:1450, plays:1900, points:32000, guesses:1300, league:3, flags:2},
    {username:'biskooit',   phone:'09001000003', wins:1320, plays:1750, points:28500, guesses:1180, league:3, flags:0},
    {username:'sniper',     phone:'09001000004', wins:1180, plays:1600, points:24800, guesses:1050, league:4, flags:0},
    {username:'Reza_Khan',  phone:'09001000005', wins:1050, plays:1450, points:21500, guesses:920, league:4, flags:0},
    {username:'Sara_77',    phone:'09001000006', wins:940,  plays:1300, points:18900, guesses:830, league:2, flags:1},
    {username:'GamerKing',  phone:'09001000007', wins:870,  plays:1200, points:16800, guesses:760, league:2, flags:0},
    {username:'NightOwl',   phone:'09001000008', wins:810,  plays:1150, points:15200, guesses:700, league:2, flags:0},
    {username:'PixelGirl',  phone:'09001000009', wins:760,  plays:1080, points:14100, guesses:650, league:1, flags:2},
    {username:'Mahdi_Pro',  phone:'09001000010', wins:710,  plays:1020, points:13200, guesses:600, league:1, flags:0},
    {username:'Zahra_Art',  phone:'09001000011', wins:660,  plays:950,  points:12100, guesses:550, league:1, flags:0},
    {username:'CrazyDraw',  phone:'09001000012', wins:610,  plays:890,  points:11000, guesses:510, league:0, flags:0},
    {username:'PaintMaster',phone:'09001000013', wins:560,  plays:820,  points:9800,  guesses:470, league:0, flags:0},
    {username:'AliReza_22', phone:'09001000014', wins:510,  plays:770,  points:8900,  guesses:430, league:0, flags:0},
    {username:'NastyDraw',  phone:'09001000015', wins:460,  plays:720,  points:8100,  guesses:390, league:0, flags:0},
    {username:'FastBrush',  phone:'09001000016', wins:410,  plays:670,  points:7300,  guesses:350, league:0, flags:0},
    {username:'ArtKing',    phone:'09001000017', wins:370,  plays:620,  points:6700,  guesses:320, league:0, flags:0}
  ];

  // Use single bcrypt hash for all default users (saves time)
  const defaultHash = await bcrypt.hash('default123', 7);
  for (const t of tops) {
    const [exist] = await conn.execute('SELECT id FROM users WHERE username=? OR phone=?', [t.username, t.phone]);
    if (exist.length) continue;
    await conn.execute(
      `INSERT INTO users (id,username,phone,password,role,avatar,province,city,coins,level,wins,plays,losses,guesses,points,league,flags,friend_limit,created_at,last_seen)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [uuid(), t.username, t.phone, defaultHash, 0, '/cdn/default-avatar.png', 'tehran', 'تهران',
       1000+Math.floor(Math.random()*50000), 5+Math.floor(Math.random()*20),
       t.wins, t.plays, t.plays-t.wins, t.guesses, t.points, t.league||0,
       t.flags||0, 50, Date.now()-Math.floor(Math.random()*1e10), Date.now()]
    );
  }
  console.log('✅ 17 default users created');

  // Public room
  const [pubExist] = await conn.execute('SELECT id FROM chat_rooms WHERE type=0 LIMIT 1');
  if (!pubExist.length) {
    await conn.execute(
      `INSERT INTO chat_rooms (id,name,type,is_open,created_at) VALUES (?,?,?,?,?)`,
      ['public', 'چت روم عمومی بلک بورد', 0, 1, Date.now()]
    );
    console.log('✅ Public room created');
  }
  for (const p of PROVINCES) {
    const [ex] = await conn.execute('SELECT id FROM chat_rooms WHERE id=?', [`p_${p}`]);
    if (ex.length) continue;
    await conn.execute(
      `INSERT INTO chat_rooms (id,name,type,province,is_open,created_at) VALUES (?,?,?,?,?,?)`,
      [`p_${p}`, `چت روم استان ${p}`, 1, p, 1, Date.now()]
    );
  }
  console.log('✅ 31 province rooms created');

  // Seed word pool (drawing words)
  try {
    const { WORDS_LEVEL_1, WORDS_LEVEL_2, WORDS_LEVEL_3, WORDS_LEVEL_4 } = require('./words');
    const [wpCount] = await conn.execute('SELECT COUNT(*) AS c FROM word_pool');
    if (wpCount[0].c === 0) {
      const insertWords = async (arr, tier) => {
        for (const w of arr) {
          try {
            await conn.execute('INSERT IGNORE INTO word_pool (word, tier, enabled) VALUES (?,?,1)', [w, tier]);
          } catch {}
        }
      };
      await insertWords(WORDS_LEVEL_1, 1);
      await insertWords(WORDS_LEVEL_2, 2);
      await insertWords(WORDS_LEVEL_3, 3);
      await insertWords(WORDS_LEVEL_4, 4);
      const [final] = await conn.execute('SELECT COUNT(*) AS c FROM word_pool');
      console.log(`✅ ${final[0].c} drawing words inserted`);
    } else {
      console.log(`⏭  word_pool already has ${wpCount[0].c} words`);
    }
  } catch (e) {
    console.warn('⚠ Could not seed word_pool:', e.message);
  }

  await conn.end();
  console.log('🎮 Database initialization complete!');
}

main().catch(e => { console.error('❌', e); process.exit(1); });