'use strict';

// هندسه، ضربه، اصطکاک و چرخش بستهٔ بیلیارد در بازی آنلاین در سرور و نمایشگر یکسان است.
const BBPoolPhysics = (() => {
  const LEFT = 44, RIGHT = 876, TOP = 44, BOTTOM = 456, R = 13.5;
  const POCKETS = [[47,47,25],[460,42,23.5],[873,47,25],[47,453,25],[460,458,23.5],[873,453,25]];
  const rack = [1,9,2,3,8,10,11,4,12,5,6,13,14,7,15];
  const head = LEFT + (RIGHT - LEFT) * .25, foot = LEFT + (RIGHT - LEFT) * .74;
  const MAX_FRAMES = 520;
  const ball = (id,x,y) => ({ id,x,y,vx:0,vy:0,pocketed:false,spinX:0,spinY:0 });
  const group = id => id >= 1 && id <= 7 ? 'solids' : id >= 9 && id <= 15 ? 'stripes' : null;
  const overlap = (balls,x,y,skip) => balls.some(b => b.id !== skip && !b.pocketed && (b.x-x)**2 + (b.y-y)**2 < (2 * R)**2);

  function newTable() {
    const balls = [ball(0,head,250)];
    let index = 0;
    for (let row = 0; row < 5; row++) for (let col = 0; col <= row; col++) {
      balls.push(ball(rack[index++], foot + row * 2 * R * .8665, 250 + (col - row / 2) * 2 * R * 1.001));
    }
    return { balls, turn:1, p1Suit:null, p2Suit:null, ballInHand:true, isBreakShot:true };
  }

  function begin(state, shot) {
    if (!shot || !Number.isFinite(shot.angle) || Math.abs(shot.angle) > Math.PI * 4 || !Number.isFinite(shot.power) || shot.power < .04 || shot.power > 1) return null;
    const table = { ...state, balls:state.balls.map(b => ({ ...b })), potted:[], first:null, rail:false, scatter:false };
    const cue = table.balls[0];
    if (table.ballInHand && shot.cuePos != null) {
      const { x,y } = shot.cuePos;
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < LEFT + R || x > RIGHT - R || y < TOP + R || y > BOTTOM - R ||
          overlap(table.balls,x,y,0) || POCKETS.some(p => (p[0]-x)**2 + (p[1]-y)**2 < p[2]**2)) return null;
      cue.x = x; cue.y = y;
    }
    const spin = shot.spin || {};
    cue.spinX = Number.isFinite(spin.x) ? Math.min(1,Math.max(-1,spin.x)) : 0;
    cue.spinY = Number.isFinite(spin.y) ? Math.min(1,Math.max(-1,spin.y)) : 0;
    const power = Math.pow(Math.max(.05,shot.power),1.32);
    const speed = Math.max(1.1, power * 25.5 * (state.isBreakShot ? 1 + power * .22 : 1));
    cue.vx = Math.cos(shot.angle) * speed; cue.vy = Math.sin(shot.angle) * speed;
    return table;
  }

  function scatter(table, speed) {
    table.scatter = true;
    const strength = Math.pow(Math.max(0,Math.min(1,(speed - 4.5) / 18.5)),1.55);
    for (const b of table.balls) if (b.id && !b.pocketed) {
      const dx = b.x - foot - R * 4.4, dy = b.y - 250, distance = Math.hypot(dx,dy) || 1;
      const radial = (4 + b.id % 6) * strength;
      b.vx += dx / distance * radial + 2.7 * strength;
      b.vy += dy / distance * radial * 1.1;
    }
  }

  function step(table, effects) {
    const balls = table.balls, substeps = 16;
    for (let sub = 0; sub < substeps; sub++) {
      for (const b of balls) {
        if (b.pocketed || (!b.vx && !b.vy)) continue;
        b.x += b.vx / substeps; b.y += b.vy / substeps;
        let mouth = false;
        for (const [x,y,r] of POCKETS) {
          const dx = x-b.x, dy = y-b.y, d2 = dx*dx+dy*dy;
          if (d2 < r*r) {
            b.pocketed = true; b.vx = b.vy = 0; table.potted.push(b.id); effects?.pocket(b.id,x);
            break;
          }
          if (d2 < (r * 1.15)**2) mouth = true;
          if (d2 < (r * 1.38)**2 && b.vx*b.vx + b.vy*b.vy > .04) {
            const pull = .14 / (substeps * Math.sqrt(d2)); b.vx += dx*pull; b.vy += dy*pull;
          }
        }
        if (b.pocketed || mouth) continue;
        const x = Math.max(LEFT+R,Math.min(RIGHT-R,b.x)), y = Math.max(TOP+R,Math.min(BOTTOM-R,b.y));
        if (x !== b.x || y !== b.y) {
          if (x !== b.x) b.vx *= -.85;
          if (y !== b.y) b.vy *= -.85;
          b.x = x; b.y = y; if (table.first != null) table.rail = true;
        }
      }
      for (let i = 0; i < balls.length; i++) for (let j = i+1; j < balls.length; j++) {
        const a = balls[i], b = balls[j];
        if (a.pocketed || b.pocketed) continue;
        const dx = b.x-a.x, dy = b.y-a.y, d2 = dx*dx+dy*dy;
        if (d2 < 1e-8 || d2 >= (2*R)**2) continue;
        const d = Math.sqrt(d2), nx = dx/d, ny = dy/d, shift = (2*R-d)*.5;
        a.x -= nx*shift; a.y -= ny*shift; b.x += nx*shift; b.y += ny*shift;
        const speed = (a.vx-b.vx)*nx+(a.vy-b.vy)*ny;
        if (speed <= 0) continue;
        const impulse = (speed < 4 ? .95 : .98)*speed;
        a.vx -= impulse*nx; a.vy -= impulse*ny; b.vx += impulse*nx; b.vy += impulse*ny;
        if (a.id === 0) {
          if (table.first == null) table.first = b.id;
          if (table.isBreakShot && !table.scatter) scatter(table,speed);
          a.vx += (nx*a.spinY*.34-ny*a.spinX*.14)*speed;
          a.vy += (ny*a.spinY*.34+nx*a.spinX*.14)*speed;
          a.spinX *= .25; a.spinY *= .2;
        }
        effects?.clack(speed,(a.x+b.x)*.5);
      }
    }
    let moving = false;
    for (const b of balls) {
      b.vx *= .9865; b.vy *= .9865;
      if (b.vx*b.vx + b.vy*b.vy < .045**2) b.vx = b.vy = 0;
      else moving = true;
    }
    return moving;
  }

  function spot(balls, id, origin) {
    const b = balls.find(ball => ball.id === id);
    for (let x = origin; x < RIGHT-R; x += R*2.1) if (!overlap(balls,x,250,id)) {
      Object.assign(b,ball(id,x,250)); return;
    }
    for (let y = TOP + R*3; y <= BOTTOM-R*3; y += R*2.1) for (let x = LEFT + R*3; x <= RIGHT-R*3; x += R*2.1) {
      if (!overlap(balls,x,y,id)) { Object.assign(b,ball(id,x,y)); return; }
    }
  }

  function simulate(state, shot) {
    const table = begin(state,shot);
    if (!table) return null;
    let frames = 1;
    while (step(table) && frames < MAX_FRAMES) frames++;
    for (const b of table.balls) b.vx = b.vy = b.spinX = b.spinY = 0;
    const shooter = state.turn, opponent = 3-shooter;
    const mine = shooter === 1 ? state.p1Suit : state.p2Suit;
    const onEight = mine && !state.balls.some(b => !b.pocketed && group(b.id) === mine);
    const scratch = table.potted.includes(0), eight = table.potted.includes(8);
    const legalFirst = table.first != null && (onEight ? table.first === 8 : mine ? group(table.first) === mine : table.first !== 8 || state.isBreakShot);
    const foul = scratch || !legalFirst || (!table.potted.length && !table.rail);
    const { balls } = table;
    if (scratch) spot(balls,0,head);
    if (eight && state.isBreakShot) spot(balls,8,foot);
    const winner = eight && !state.isBreakShot ? (onEight && !foul ? shooter : opponent) : null;
    const pocketed = table.potted.map(group).filter(Boolean);
    let p1Suit = state.p1Suit, p2Suit = state.p2Suit;
    if (!foul && !mine && pocketed.length && !state.isBreakShot) {
      const suit = pocketed[0], other = suit === 'solids' ? 'stripes' : 'solids';
      [p1Suit,p2Suit] = shooter === 1 ? [suit,other] : [other,suit];
    }
    const keepTurn = !foul && (mine ? pocketed.includes(mine) : pocketed.length || eight);
    return { frames, winner, foul, table:{ balls, p1Suit, p2Suit, turn:keepTurn ? shooter : opponent, ballInHand:foul, isBreakShot:false } };
  }

  return { newTable, begin, step, simulate };
})();

if (typeof module !== 'undefined') module.exports = BBPoolPhysics;
