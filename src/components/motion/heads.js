import { winnerLabel } from './prize';
import * as T from 'three';
import { readEvent } from './roster.js';
import { FontLoader } from 'three/examples/jsm/loaders/FontLoader.js';
import { TextGeometry } from 'three/examples/jsm/geometries/TextGeometry.js';
import fmt from './heads-black.json';
export async function create(input, assets) {
  let winner = '';

  const W = 1080,
    H = 1920,
    pi = Math.PI,
    cl = (x) => Math.min(1, Math.max(0, x)),
    e = (x) => 1 - (1 - cl(x)) ** 3,
    S = (x) => cl(x) ** 2 * (3 - 2 * cl(x));
  const make = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
  const c = make(W, H),
    g = c.getContext('2d', { alpha: false }),
    r = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  r.setSize(W, H);
  const cam = new T.PerspectiveCamera((2 * Math.atan(960 / 1500) * 180) / pi, W / H, 40, 5000),
    scene = new T.Scene();
  cam.position.z = 1500;
  const add = (p, m, x = 0, y = 0, z = 0) => {
    p.add(m);
    m.position.set(x, y, z);
    return m;
  };
  const mat = (color, metalness = 0.8, roughness = 0.24) =>
    new T.MeshStandardMaterial({ color, metalness, roughness });
  const obj = (p, geom, m, ...pos) => add(p, new T.Mesh(geom, m), ...pos);
  const texture = (a) => {
    let m = new T.CanvasTexture(a);
    m.colorSpace = T.SRGBColorSpace;
    m.anisotropy = 8;
    return m;
  };
  const flat = (a) =>
    new T.MeshBasicMaterial({ map: texture(a), transparent: true, side: T.DoubleSide });
  const fill = add(scene, new T.DirectionalLight(0xbde4ff, 3), 2, -4, 6),
    key = add(scene, new T.DirectionalLight(0xffffff, 4), 1, 1, 4);
  add(scene, new T.HemisphereLight(0xe3f6ff, 0x0e54c1, 1.2));
  const chrome = mat(0xb8d5ed, 0.64),
    navy = mat(0x05265a, 0.42),
    blue = mat(0x106cff, 0.32);
  function grad(ctx, y, h, colors) {
    let a = ctx.createLinearGradient(0, y, 0, y + h);
    colors.forEach((v, i) => a.addColorStop(i / (colors.length - 1), v));
    return a;
  }
  function ink(p, v, x, y, size, weight, align, color, limit = 1024, font = 'Display') {
    p.textAlign = align;
    p.font = weight + ' ' + size + 'px ' + font;
    p.fillStyle = color;
    p.fillText(v, x, y, limit);
  }

  const { sin, cos, exp, pow } = Math,
    tau = 2 * pi;
  let seed = 77;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const load = async (src) => {
    let im = new Image();
    im.crossOrigin = 'anonymous';
    im.src = src;
    await im.decode();
    return im;
  };
  let sky, pair;
  const tex = make(1024, 512),
    a = tex.getContext('2d');
  a.fillStyle = grad(a, 0, 512, [
    '#00142c',
    '#197bd5',
    '#ffffff',
    '#0a244b',
    '#08132a',
    '#9fdbff',
    '#002664',
  ]);
  a.fillRect(0, 0, 1024, 512);
  for (let i = 0; i < 105; i++) {
    a.fillStyle = ['#ffffff', '#176bde', '#071122', '#bce9ff'][i % 4];
    a.fillRect(rand() * 1024, rand() * 500, rand() * 87, rand() * 135);
  }
  scene.environment = texture(tex);
  scene.environment.mapping = T.EquirectangularReflectionMapping;
  const font = new FontLoader().parse(fmt);
  const vs = add(scene, new T.Group());
  for (let i = 0; i < 2; i++) {
    const geo = new TextGeometry('VS'[i], {
      font,
      size: 99,
      depth: 21,
      bevelEnabled: true,
      bevelSize: 2.7,
      bevelThickness: 3,
      bevelSegments: 6,
      curveSegments: 12,
    });
    geo.center();
    const l = obj(vs, geo, [mat(0xc8efff, 0.81, 0.22), mat(0x387ecb, 0.85, 0.12)], i ? 38 : -36);
    l.scale.y = 1.32;
  }
  let shards = Array.from({ length: 210 }, (_, i) => {
    const m = obj(
      scene,
      new T.OctahedronGeometry(1, 0),
      mat(i % 3 ? 0x93d6ff : 0x0750db, 0.84, 0.09)
    );
    let ang = rand() * tau,
      speed = rand() * 610 + 180,
      tw = rand() * 6,
      dt = rand() * 0.12,
      k = rand() * 18 + 3,
      z = rand() * 900 - 460;
    return (t) => {
      let u = t - 2.47 - dt;
      m.visible = u > 0 && u < 2.4;
      if (!m.visible) return;
      m.position.set(speed * cos(ang) * u, 95 + u * speed * sin(ang) - 385 * u * u, z * u);
      m.rotation.set(ang + tw * u, tw * 2 * u, ang + tw * u);
      let f = k * (1 - cl(u / 1.8)) ** 2;
      m.scale.set(f * 0.45, f * (0.5 + tw / 2), f * 0.41);
    };
  });
  const init = async (data, urls) => {
    winner = winnerLabel(data.award, urls.tournamentId);
    const people = readEvent('HEADS_UP_SWITCH', data, urls.tournamentId);
    if (!people) throw Error('Missing Matchup');
    for (const [name, url] of Object.entries(urls.fonts)) {
      let f = new FontFace(name, 'url(' + url + ')', { weight: '100 900' });
      document.fonts.add(await f.load());
    }
    sky = await load(urls.images[0]);
    pair = await Promise.all(
      people.map(async (person) => ({ ...person, im: await load(urls.avatars[person.avatar]) }))
    );
    return pair.map((p) => [p.username, p.chips.toLocaleString('en-US')]);
  };
  function bloom(x, y, R, h, color, alpha) {
    if (alpha <= 0) return;
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = cl(alpha);
    g.translate(x, y);
    g.scale(R, h);
    let z = g.createRadialGradient(0, 0, 0, 0, 0, 1);
    z.addColorStop(0, '#fff');
    z.addColorStop(0.16, color);
    z.addColorStop(1, '#00256300');
    g.fillStyle = z;
    g.fillRect(-1, -1, 2, 2);
    g.restore();
  }
  function flash(x, y, k) {
    bloom(x, y, 160, 136, '#3289fa', k);
    bloom(x, y, 360, 6, '#8aeaff', k);
    bloom(x, y, 5, 82, '#d1f9ff', k);
  }
  function bolt(x, y, X, Y, t, life) {
    if (life < 0.02) return;
    let s = Math.floor(t * 24) * 17;
    const hash = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296 - 0.5;
    };
    function fork(x, y, X, Y, n, w) {
      const pts = [[x, y]];
      for (let j = 1; j <= n; j++) {
        let k = j / n;
        pts.push([
          x + (X - x) * k + (j === n ? 0 : hash() * w * 11),
          y + (Y - y) * k + hash() * w * 4,
        ]);
      }
      for (let [c, f, d] of [
        ['#0058ff', 6, 0.18],
        ['#3faeff', 2.4, 0.6],
        ['#e8ffff', 0.72, 1],
      ]) {
        g.globalAlpha = life * d;
        g.strokeStyle = c;
        g.lineWidth = w * f;
        g.beginPath();
        for (let p of pts) g.lineTo(...p);
        g.stroke();
      }
      if (n > 20)
        for (let i = 0; i < 7; i++) {
          let [a, b] = pts[3 + Math.floor((hash() + 0.5) * (n - 6))];
          fork(a, b, a + hash() * 285, b + hash() * 148 + 93, 9, 2);
        }
    }
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.lineJoin = 'round';
    fork(x, y, X, Y, 36, 5);
    g.restore();
  }
  const rain = Array.from({ length: 600 }, () => [
    rand() * 1200,
    rand() * 1920,
    650 + rand() * 1480,
    rand(),
  ]);
  function metal(str, x, y, size, width, blue = false) {
    g.save();
    g.translate(x, y);
    g.shadowColor = '#000a';
    g.shadowBlur = 13;
    g.shadowOffsetY = 8;
    let paint = grad(
      g,
      -size * 0.8,
      size * 0.87,
      blue ? ['#fff', '#cdf5ff', '#57bfff', '#b9efff'] : ['#fff', '#c6ddff', '#fcfeff', '#b3ceec']
    );
    ink(g, str, 0, 5, size, 880, 'center', '#063e7e', width);
    g.shadowColor = 'transparent';
    ink(g, str, 0, 0, size, 880, 'center', paint, width);
    g.restore();
  }
  function orbit(t, i, front) {
    const x = i ? 815 : 265;
    let u = t - (i ? 1.47 : 0.56);
    if (u < 0) return;
    let burst =
      exp(-(((u - 0.5) / 0.38) ** 2)) + 0.7 * exp(-(((t - (i ? 6.34 : 4.5)) / 0.53) ** 2));
    g.save();
    g.globalCompositeOperation = 'lighter';
    const sign = i ? -1 : 1;
    for (let j = 0; j < 3; j++) {
      let theta = (t * 3.9 + i * pi + j * 0.17) * sign;
      for (let k = 0; k < 44; k++) {
        let angle = theta - k * 0.052 * sign;
        if (sin(angle) > 0 !== front) continue;
        let y = 1100 - 190 * burst + 51 * sin(angle) + burst * 85 * cos(angle) + j * 6;
        let X = x + (212 + j * 4) * cos(angle);
        g.globalAlpha = (1 - k / 44) ** 2 * cl(u * 2) * (0.25 + burst * 0.57);
        g.strokeStyle = j ? '#1473ff' : '#d4fbff';
        g.lineWidth = j ? 4 : 3;
        g.beginPath();
        g.moveTo(X, y);
        let z = angle - 0.061 * sign;
        g.lineTo(
          x + (212 + j * 4) * cos(z),
          y + 51 * (sin(z) - sin(angle)) + burst * 85 * (cos(z) - cos(angle))
        );
        g.stroke();
        if (k === 0 && !j) flash(X, y, 0.31 + burst * 0.35);
      }
    }
    g.restore();
  }

  function entrance(i, t) {
    let p = pair[i],
      x = i ? 815 : 265,
      side = i ? 1 : -1,
      dt = t - (i ? 1.46 : 0.56),
      u = e(dt / 0.5);
    if (u <= 0) return;
    let a = exp(-(((dt - 0.37) / 0.24) ** 2));
    bloom(x, 889, 340, 448, '#168aff', 0.42 + 0.4 * a + 0.08 * cos(3 * t + i));
    g.save();
    g.globalAlpha = u;
    g.translate(x + side * 435 * (1 - u), 1141);
    if (i) g.scale(-1, 1);
    let h = 650,
      w = (h * p.im.width) / p.im.height;
    g.fillStyle = '#000a';
    g.beginPath();
    g.ellipse(0, -4, 167, 24, 0, 0, tau);
    g.fill();
    g.save();
    g.beginPath();
    g.moveTo(-235, -700);
    g.lineTo(235, -700);
    g.lineTo(235, -19);
    g.quadraticCurveTo(0, 26, -235, -19);
    g.clip();
    g.shadowBlur = 25;
    g.shadowColor = '#68baff';
    g.drawImage(p.im, -w / 2, -h + 20, w, h);
    g.restore();
    g.restore();
    flash(x, 1128, a);
    let k = e((dt - 0.28) / 0.39);
    g.save();
    g.globalAlpha = k;
    g.translate(side * (1 - k) * 280, 0);
    metal(p.username, x, 1363, 84, 449);
    metal(p.chips.toLocaleString('en-US'), x, 1469, 95, 446, true);
    ink(g, 'C H I P S', x, 1523, 34, 800, 'center', '#cdeaff');
    g.restore();
  }
  const draw = (t) => {
    g.drawImage(sky, 0, 0, W, H);
    let flare = (q) => exp(-(((t - q) / 0.107) ** 2));
    const left = flare(0.88) + 0.49 * flare(4.5),
      right = flare(1.8) + 0.46 * flare(6.34),
      both = flare(2.52);
    g.fillStyle = grad(g, 1170, 520, ['#00051200', '#010a20f2', '#010d22ed', '#00091800']);
    g.fillRect(0, 1170, W, 530);
    for (let [x, y, s, b] of rain) {
      let yy = (y + t * s) % 1920;
      g.strokeStyle = 'rgba(157,213,255,' + (0.06 + 0.29 * b) + ')';
      g.lineWidth = 0.4 + 1.2 * b;
      g.beginPath();
      g.moveTo(x - yy * 0.04, yy);
      g.lineTo(x - yy * 0.04 - 1.4, yy + 14 * b + 6);
      g.stroke();
    }
    for (let i = 0; i < 2; i++) {
      let x = i ? 815 : 265;
      for (let j = 0; j < 14; j++) {
        let u = (t * 0.84 + j * 0.379) % 1;
        g.strokeStyle = 'rgba(129,216,255,' + 0.42 * (1 - u) + ')';
        g.beginPath();
        g.ellipse(x + 210 * sin(j * 7.5), 1630 + 233 * cos(j * 8.2), u * 35, u * 7, 0, 0, tau);
        g.stroke();
      }
    }
    bolt(135, 478, 265, 1120, t, left);
    bolt(916, 0, 815, 1120, t, right);
    bloom(130, 490, 740, 680, '#499fff', left * 0.8);
    bloom(890, 144, 760, 810, '#558cff', right * 0.77);
    for (let i of [0, 1]) {
      orbit(t, i, false);
      entrance(i, t);
      orbit(t, i, true);
    }
    bolt(540, 399, 540, 1245, t, both + 0.45 * flare(5.38));
    const q = e((t - 2.1) / 0.43);
    vs.visible = q > 0;
    vs.position.set(0, 98, 870 * (1 - q) + 15 * sin(t * 3));
    vs.rotation.set(0.12 * sin(t * 2), -pi * 1.52 * (1 - q) + 0.21 * sin(3 * t), -0.105);
    for (let f of shards) f(t);
    key.position.set(3 * sin(t * 3), 2, 4);
    r.render(scene, cam);
    g.drawImage(r.domElement, 0, 0);
    flash(540, 865, both);
    bloom(540, 865, 700, 720, '#73c8ff', both * 0.63);
    for (let [x, y, k] of [
      [125, 166, 0],
      [294, 348, 1],
      [589, 167, 2],
      [790, 366, 3],
      [1035, 175, 4],
    ])
      flash(x, y, 0.69 * cl(cos(2.2 * t - k * 1.32)) ** 16);
    if (winner && t > 2.58) {
      const u = e((t - 2.58) / 0.52);
      g.save();
      g.globalAlpha = u;
      g.translate(0, (1 - u) * 55);
      g.fillStyle = grad(g, 1528, 277, ['#00081b00', '#000815ed', '#000b20ed', '#00081800']);
      g.fillRect(0, 1528, W, 277);
      for (let side of [-1, 1]) {
        const line = g.createLinearGradient(540 + side * 210, 0, 540 + side * 456, 0);
        line.addColorStop(0, '#98e5ff');
        line.addColorStop(1, '#1056aa00');
        g.fillStyle = line;
        g.fillRect(540 + side * 210, 1590, side * u * 246, 3);
      }
      metal('Winner’s Total', 540, 1607, 49, 390, true);
      g.globalAlpha = e((t - 2.73) / 0.45);
      metal(winner, 540, 1716, 98, 856);
      g.restore();
    }
    g.fillStyle = 'rgba(0,4,13,' + (1 - e(t / 0.44)) + ')';
    g.fillRect(0, 0, W, H);
  };

  try {
    await init(input, assets);
  } catch (e) {
    r.dispose();
    throw e;
  }

  return { draw, canvas: c, renderer: r, scene: scene };
}
