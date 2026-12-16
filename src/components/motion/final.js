import * as T from 'three';
export async function create(input, assets) {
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
  function coin(n, R) {
    const p = new T.Group(),
      d = make(768, 768),
      a = d.getContext('2d');
    a.translate(384, 384);
    for (let [rad, color] of [
      [384, '#eefbff'],
      [373, '#03225c'],
      [319, '#82c8ff'],
      [310, '#001433'],
      [298, '#fff'],
      [285, grad(a, -300, 600, ['#358fff', '#072e82', '#01133a', '#0c5cac'])],
    ]) {
      a.fillStyle = color;
      a.beginPath();
      a.arc(0, 0, rad, 0, 2 * pi);
      a.fill();
    }
    for (let j = 0; j < 120; j++) {
      a.rotate(pi / 60);
      a.fillStyle = j % 10 < 4 ? '#f2fcff' : '#3a83cd';
      a.fillRect(-9, -372, 17, j % 10 < 4 ? 50 : 10);
    }
    let met = grad(a, -210, 420, ['#fff', '#bce6ff', '#fff', '#9cbdde', '#eefaff']);
    if (n) ink(a, String(n), 0, 151, 423, 900, 'center', met);
    else {
      ink(a, '♠', 0, 132, 392, 900, 'center', met, 470, 'Arial');
      let txt = 'SMARTER.POKER   •   CLUB ARENA   •   ';
      a.save();
      a.font = 'bold 46px Arial';
      a.textAlign = 'center';
      a.fillStyle = 'white';
      a.rotate(-1.08);
      for (let l of txt) {
        a.fillText(l, 0, -216);
        a.rotate((2 * pi) / txt.length);
      }
      a.restore();
    }
    let base = obj(p, new T.CylinderGeometry(R, R, R * 0.28, 96), navy);
    base.rotation.x = pi / 2;
    for (let sign of [1, -1]) {
      let face = obj(p, new T.CircleGeometry(0.99 * R, 96), flat(d), 0, 0, sign * 0.149 * R);
      face.rotation.y = sign === 1 ? 0 : pi;
      obj(p, new T.TorusGeometry(R * 0.975, R * 0.024, 8, 96), chrome, 0, 0, sign * 0.14 * R);
    }
    for (let j = 0; j < 12; j++) {
      let f = (j * pi) / 6;
      let inlay = obj(
        p,
        new T.BoxGeometry(0.18 * R, 0.1 * R, 0.28 * R),
        chrome,
        -0.958 * R * Math.sin(f),
        0.958 * R * Math.cos(f)
      );
      inlay.rotation.z = f;
    }
    return p;
  }
  let first, hero, token, rows, players, bump;
  const num = (v) => (Number.isFinite(v) && v >= 0 ? Math.trunc(v).toLocaleString('en-US') : '—');
  const init = async (data, urls) => {
    for (const [name, url] of Object.entries(urls.fonts)) {
      let f = new FontFace(name, 'url(' + url + ')', { weight: '100 900' });
      document.fonts.add(await f.load());
    }
    [first, hero] = await Promise.all(
      urls.images.map(async (src) => {
        let im = new Image();
        im.crossOrigin = 'anonymous';
        im.src = src;
        await im.decode();
        return im;
      })
    );
    await loadArt(urls.avatars);
    players = data.players.slice().sort((a, b) => b.chips - a.chips);
    token = add(scene, coin(0, 475));
    bump = add(scene, new T.Group());
    for (let j of [-1, 1])
      for (let i = 0; i < 4; i++) {
        let stack = add(bump, new T.Group(), j * (336 + i * 135), -947, 0);
        for (let k = 0; k < 4 + i * 3; k++) {
          let chip = add(stack, coin(0, 69), 0, k * 20, 0);
          chip.rotation.set(-pi / 2, 0, k * 1.4);
        }
      }
    const h = Math.min(109, 756 / players.length),
      start = 1830 - h * players.length;
    rows = players.map(({ username, chips }, i) => {
      let row = add(scene, new T.Group()),
        sheet = make(1920, Math.ceil((h - 7) * 2)),
        a = sheet.getContext('2d');
      a.scale(2, 2);
      let b = h - 7;
      a.beginPath();
      a.moveTo(0, 0);
      a.lineTo(960, 0);
      a.lineTo(938, b);
      a.lineTo(0, b);
      a.closePath();
      a.clip();
      a.fillStyle = grad(
        a,
        0,
        b,
        i
          ? ['#23436a', '#0e233f', '#061731', '#081629']
          : ['#2a88d9', '#0d50ac', '#083387', '#072059']
      );
      a.fillRect(0, 0, 960, b);
      a.fillStyle = grad(a, 0, b, ['#b3e6ff', '#4283be', '#053776']);
      a.fillRect(0, 0, 960, 2);
      a.fillStyle = '#87ceff';
      a.fillRect(0, b - 2, 960, 2);
      a.fillStyle = '#040c1e99';
      a.beginPath();
      a.moveTo(610, 0);
      a.lineTo(960, 0);
      a.lineTo(960, b);
      a.lineTo(580, b);
      a.fill();
      a.fillStyle = '#000b1c';
      a.fillRect(115, b - 9, 438, 4);
      a.fillStyle = '#76dfff';
      a.fillRect(115, b - 9, (438 * chips) / Math.max(1, players[0].chips), 4);
      let size = Math.min(58, b * 0.63);
      a.shadowColor = '#000a';
      a.shadowBlur = 5;
      a.shadowOffsetY = 4;
      ink(a, username, 113, b * 0.447 + size * 0.33, size, 740, 'left', '#f7fbff', 451);
      ink(a, num(chips), 900, b * 0.5 + size * 0.35, size, 790, 'right', '#fff', 279);
      obj(row, new T.PlaneGeometry(960, b), flat(sheet));
      let badge = add(row, coin(i + 1, Math.min(46, b * 0.458)), -428, 0, 6);
      return { row, badge, y: 960 - start - h * (i + 0.5), username, chips };
    });
    return rows.map((v) => [v.username, num(v.chips)]);
  };
  function star(x, y, d) {
    if (d < 1) return;
    g.save();
    g.translate(x, y);
    g.globalCompositeOperation = 'lighter';
    let h = g.createRadialGradient(0, 0, 0, 0, 0, d);
    ['#ffffff', '#87c6ff8c', '#57a1ff33', '#0d66ed00'].forEach((v, i) =>
      h.addColorStop([0, 0.09, 0.26, 1][i], v)
    );
    g.fillStyle = h;
    for (let [w, b] of [
      [1, 1],
      [3, 0.036],
      [0.043, 1.15],
    ]) {
      g.save();
      g.scale(w, b);
      g.fillRect(-d, -d, d * 2, d * 2);
      g.restore();
    }
    g.restore();
  }
  let art;
  async function loadArt(urls) {
    art = await Promise.all(
      urls.map(async (src) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.src = src;
        await im.decode();
        return im;
      })
    );
  }
  function seat(i, x, bottom, h, angle = 0, flip = false) {
    const im = art[i],
      k = h / 240;
    if (!im) return;
    g.save();
    g.translate(x, bottom);
    g.rotate(angle);
    g.scale(flip ? -k : k, k);
    if (i === 4 || i === 6) {
      g.beginPath();
      g.ellipse(0, -152, 150, 162, 0, 0, 2 * pi);
      g.clip();
    }
    g.beginPath();
    g.moveTo(-132, -320);
    g.lineTo(132, -320);
    g.lineTo(132, -6);
    g.quadraticCurveTo(0, 7, -132, -6);
    g.closePath();
    g.clip();
    g.shadowColor = '#000b';
    g.shadowBlur = 10 * k;
    g.shadowOffsetY = 4 * k;
    const offset = [30, 30, 70, 28, 46, 27, 27, 42, 27][i];
    g.drawImage(im, -125, -240 - offset, 250, (250 * im.height) / im.width);
    g.restore();
  }
  function feature() {
    seat(0, 540, 808, 157);
    seat(1, 378, 819, 150, -0.06);
    seat(3, 700, 819, 150, 0.06);
    seat(2, 220, 857, 153, -0.18);
    seat(5, 861, 857, 157, 0.18, true);
    seat(4, 93, 944, 145, -0.09);
    seat(6, 982, 944, 151, 0.1, true);
    seat(7, 242, 1000, 147, 0.13);
    seat(8, 834, 1000, 153, -0.13, true);
  }
  function openShot() {
    const pos = [
      [91, 815],
      [196, 780],
      [306, 768],
      [417, 761],
      [529, 759],
      [715, 763],
      [811, 767],
      [904, 783],
      [996, 814],
    ];
    const ids = [7, 4, 2, 1, 0, 3, 5, 6, 8];
    pos.forEach(([x, y], i) =>
      seat(ids[i], x, y, 109 + Math.abs(i - 4) * 2, (i - 4) * 0.045, i > 5)
    );
  }

  function broadcast(t) {
    const scale = 1080 / hero.width,
      hh = hero.height * scale;
    g.fillStyle = '#020813';
    g.fillRect(0, 0, W, H);
    g.drawImage(hero, 0, 0, W, hh);
    feature();
    g.fillStyle = grad(g, hh - 230, 230, ['#02081300', '#020813']);
    g.fillRect(0, hh - 230, W, 231);
    g.save();
    g.globalCompositeOperation = 'screen';
    for (let j = 0; j < 8; j++) {
      let x = 85 + j * 130,
        y = 340 + 64 * Math.sin((pi * j) / 7),
        z = x + 340 * Math.sin(t * 1.83 + j * 0.72);
      g.save();
      g.translate(x, y);
      g.rotate(Math.atan2(x - z, 450));
      let a = grad(g, 0, 540, ['#c4eaff5d', '#409cff26', '#1e73ff00']);
      g.fillStyle = a;
      g.beginPath();
      g.moveTo(-4, 0);
      g.lineTo(-112, 540);
      g.lineTo(112, 540);
      g.lineTo(4, 0);
      g.fill();
      g.restore();
      star(x, y, 14 + 40 * (0.5 + 0.5 * Math.sin(4 * t + j)));
    }
    for (let i = 0; i < 96; i++)
      star(
        20 + ((i * 217) % 1040),
        510 + ((i * 137) % 178),
        77 * cl(Math.cos(t * 4.1 + i * 2.76)) ** 96
      );
    for (let [i, [x, y]] of [
      [92, 132],
      [437, 130],
      [505, 248],
      [640, 123],
      [895, 242],
      [1030, 132],
    ].entries())
      star(x, y, 90 * cl(Math.cos(t * 2.43 - i * 0.9)) ** 13);
    g.restore();
  }
  const draw = (t) => {
    let u = cl((t - 0.75) / 0.9),
      v = e((t - 2.46) / 0.55);
    if (t < 1.2) {
      let k = Math.max(W / first.width, H / first.height);
      g.drawImage(
        first,
        (W - first.width * k) / 2,
        (H - first.height * k) / 2,
        first.width * k,
        first.height * k
      );
      openShot();
      g.save();
      g.translate(49, 895);
      g.scale(0.246, 0.268);
      openShot();
      g.restore();
      star(211, 866, 42 + 25 * Math.sin(11 * t));
      for (let i = 0; i < 20; i++)
        star((i * 233) % 1070, 300 + i * 29, 63 * cl(Math.sin(i + t * 5)) ** 60);
    } else broadcast(t);
    g.save();
    g.globalAlpha = v;
    g.fillStyle = grad(g, 932, 540, ['#01091900', '#020c1af5', '#000718', '#020813']);
    g.fillRect(0, 932, W, 990);
    const y = 1830 - rows.length * Math.min(109, 756 / rows.length);
    g.fillStyle = grad(g, y - 86, 78, ['#bde1ff', '#fff', '#c9dff5', '#7391b6']);
    g.beginPath();
    g.moveTo(60, y - 86);
    g.lineTo(1020, y - 86);
    g.lineTo(999, y - 9);
    g.lineTo(60, y - 9);
    g.fill();
    ink(g, 'RANK', 110, y - 36, 28, 900, 'center', '#091f40');
    ink(g, 'FINALISTS', 177, y - 32, 42, 900, 'left', '#091f40');
    ink(g, 'CHIP COUNT', 958, y - 32, 42, 900, 'right', '#091f40');
    ink(g, 'C L U B   A R E N A', 540, 1886, 32, 790, 'center', '#c1e0ff');
    g.restore();
    bump.visible = t >= 1.2 && t < 3.05;
    bump.position.y = -400 * (1 - e((t - 1.23) / 0.7) + S((t - 2.39) / 0.55));
    if (t >= 1.2 && t < 3) {
      g.save();
      g.globalAlpha = e((t - 1.39) / 0.6) * (1 - S((t - 2.35) / 0.3));
      ink(
        g,
        players.length + ' FINALISTS',
        540,
        1660,
        88,
        880,
        'center',
        grad(g, 1580, 90, ['white', '#a4cbfb', '#fff']),
        720
      );
      ink(g, 'C L U B   A R E N A', 540, 1740, 32, 790, 'center', '#97cfff');
      g.restore();
    }
    token.visible = u > 0 && u < 1;
    token.position.set(2100 * (u - 0.5), 130 * Math.sin(2 * pi * u), 950 - 550 * Math.abs(u - 0.5));
    token.rotation.set(0.26 * Math.sin(t * 7), 2 * pi * (u - 0.5), 0.6 * u - 0.21);
    key.position.x = 6 * Math.cos(t * 6);
    rows.forEach(({ row, badge, y }, i) => {
      let a = e((t - 2.64 - i * 0.095) / 0.49);
      row.visible = a > 0;
      row.rotation.x = -1.46 * (1 - a);
      row.position.set(-820 * (1 - a), y, 0);
      badge.rotation.y = pi * 2 * (a - 1);
    });
    r.render(scene, cam);
    g.drawImage(r.domElement, 0, 0);
    star(540, 850, 1100 * cl(1 - Math.abs(t - 1.2) * 14));
    if (t > 2.53 && t < 3.38) star(30 + 1010 * S((t - 2.53) / 0.85), y - 90, 76);
  };

  try {
    await init(input, assets);
  } catch (e) {
    r.dispose();
    throw e;
  }

  return { draw, canvas: c, renderer: r, scene: scene };
}
