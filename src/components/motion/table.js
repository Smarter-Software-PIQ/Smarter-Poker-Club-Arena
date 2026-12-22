import * as T from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
const PI = Math.PI,
  tau = PI * 2,
  cos = Math.cos,
  sin = Math.sin,
  find = (el, s) => el.parentElement?.querySelector(s);
export function studio(parent, ratio = 1, style = '') {
  const r = new T.WebGLRenderer({
    alpha: true,
    antialias: true,
    powerPreference: 'high-performance',
  });
  const c = r.domElement;
  c.style.cssText =
    'position:absolute;pointer-events:none;inset:0;width:100%;height:100%;z-index:2;' + style;
  parent.appendChild(c);
  r.setSize(1100, 1100 / ratio, false);
  const s = new T.Scene(),
    cam = new T.PerspectiveCamera(30, ratio, 0.1, 30);
  cam.position.z = 3.84;
  const env = document.createElement('canvas');
  env.width = 1024;
  env.height = 512;
  const x = env.getContext('2d'),
    g = x.createLinearGradient(0, 0, 0, 512);
  for (const [u, color] of [
    [0, '#719bcc'],
    [0.21, '#e5f1ff'],
    [0.35, '#10172b'],
    [0.46, '#213c60'],
    [0.48, '#fafcff'],
    [0.53, '#060a14'],
    [0.73, '#5c7fab'],
    [1, '#010819'],
  ])
    g.addColorStop(u, color);
  x.fillStyle = g;
  x.fillRect(0, 0, 1024, 512);
  for (let i = 0; i < 25; i++) {
    x.fillStyle = ['#fff', '#172d4d', '#00030a', '#60bcff', '#e5fbff'][i % 5];
    x.fillRect((i * 181) % 1024, 40 + ((i * 29) % 300), 5 + ((i * 17) % 65), 160);
  }
  const texture = new T.CanvasTexture(env);
  texture.colorSpace = T.SRGBColorSpace;
  texture.mapping = T.EquirectangularReflectionMapping;
  s.environment = texture;
  s.environmentIntensity = 1.7;
  const light = new T.DirectionalLight(0xeefaff, 3.4);
  s.add(light);
  const fill = new T.DirectionalLight(0x368bff, 3);
  fill.position.set(-3, -2, 1);
  s.add(fill);
  const root = new T.Group();
  s.add(root);
  function mat(color, metalness = 0.94, roughness = 0.18) {
    return new T.MeshStandardMaterial({ color, metalness, roughness });
  }
  const steel = mat(0xc9deef),
    night = mat(0x121e30, 0.85, 0.28),
    blue = mat(0x0754ad, 0.72, 0.19),
    ice = mat(0x72dcff, 0.55, 0.14),
    opal = mat(0xf5fcff, 0.5, 0.08);
  function add(geo, m, z = 0, p = root) {
    const o = new T.Mesh(geo, m);
    o.position.z = z;
    p.add(o);
    return o;
  }
  function rim(a, b, z, m = steel, d = 0.01, p = root) {
    const w = Math.min(0.007, (b - a) / 3);
    return add(
      new T.LatheGeometry(
        [
          [a, 0],
          [a, d - w],
          [a + w, d],
          [b - w, d],
          [b, d - w],
          [b, 0],
        ].map(([x, y]) => new T.Vector2(x, y)),
        180
      ).rotateX(PI / 2),
      m,
      z,
      p
    );
  }
  function dots(n, R, geo, m, z, p = root, offset = 0) {
    return add(
      mergeGeometries(
        Array.from({ length: n }, (_, i) =>
          geo
            .clone()
            .translate(0, R, 0)
            .rotateZ(offset + (i * tau) / n)
        )
      ),
      m,
      z,
      p
    );
  }
  function play(update) {
    let time = performance.now();
    function frame(now) {
      if (!c.isConnected) {
        release(s, r);
        return;
      }
      let t = (now - time) / 1000;
      light.position.set(3 * cos(t * 1.7), 2 * sin(t * 1.7), 1.4);
      s.environmentRotation.y = t * 0.62;
      update(t);
      r.render(s, cam);
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }
  return { root, rim, dots, play, add, steel, night, blue, ice, opal, mat };
}
export function bezel(el) {
  const { root, rim, dots, play, add, steel, night, blue, ice, opal } = studio(el);
  rim(0.933, 0.987, -0.07, night, 0.068);
  rim(0.963, 0.98, -0.01);
  rim(0.944, 0.96, 0, blue);
  rim(0.935, 0.944, 0);
  dots(192, 0.952, new T.BoxGeometry(0.005, 0.012, 0.005), steel, 0.013);
  dots(8, 0.822, new T.TorusGeometry(0.039, 0.009, 10, 32), steel, 0.015);
  dots(8, 0.822, new T.OctahedronGeometry(0.033, 1), ice, 0.02);
  dots(8, 0.822, new T.OctahedronGeometry(0.012), opal, 0.047);
  rim(0.684, 0.699, 0.004);
  rim(0.224, 0.24, 0.012);
  rim(0.24, 0.251, 0, blue);
  const inlay = new T.Group();
  root.add(inlay);
  for (let j = 0; j < 8; j++) {
    const start = (j * PI) / 4 + 0.099,
      end = ((j + 1) * PI) / 4 - 0.099;
    const track = new T.Shape();
    track.absarc(0, 0, 0.871, start, end, false);
    track.absarc(0, 0, 0.796, end, start, true);
    track.closePath();
    const backing = add(
      new T.ExtrudeGeometry(track, {
        depth: 0.018,
        bevelThickness: 0.006,
        bevelSize: 0.005,
        bevelSegments: 3,
        curveSegments: 16,
      }),
      night,
      0.003,
      inlay
    );
    const edge = add(new T.TorusGeometry(0.864, 0.004, 6, 32, end - start), steel, 0.027, inlay);
    edge.rotation.z = start;
    for (let k = 0; k < 9; k++) {
      const theta = start + 0.046 + (k * (end - start - 0.092)) / 8;
      const facet = add(new T.OctahedronGeometry(0.027), k === 4 ? ice : blue, 0.028, inlay);
      facet.scale.set(1.29, 0.94, 0.69);
      facet.rotation.z = theta;
      facet.position.set(0.828 * cos(theta), 0.828 * sin(theta), 0.027);
    }
  }
  const carriage = new T.Group();
  root.add(carriage);
  for (let k = 0; k < 13; k++) {
    let gem = add(
      new T.SphereGeometry(0.0135 * (1 - k / 15), 8, 6),
      k < 3 ? opal : ice,
      0.02,
      carriage
    );
    gem.position.set(-0.917 * sin(0.032 * k), 0.917 * cos(0.032 * k), 0.022);
  }
  const hand = add(new T.OctahedronGeometry(0.037), opal, 0.031, carriage);
  hand.scale.y = 1.6;
  hand.position.y = 0.706;
  const pulse = dots(48, 0.925, new T.BoxGeometry(0.017, 0.005, 0.01), ice, 0.025);
  play((t) => {
    const ptr = find(el, '.sw__selector-orbit,.bpw__selector-orbit');
    if (ptr) {
      let m = new DOMMatrix(getComputedStyle(ptr).transform);
      carriage.rotation.z = -Math.atan2(m.b, m.a);
    }
    pulse.rotation.z = -t * 0.17;
    hand.rotation.y = t * 4;
    root.rotation.x = 0.065 * Math.exp(-2.6 * t) * cos(4 * t);
  });
}
export function flash(host, n, span, delay = 0, fire = false) {
  const f = fire ? ['#ff8734', '#ffedba', '#fff'] : ['#55baff', '#e2faff', '#fff'];
  for (let k = 0; k < n; k++) {
    const p = document.createElement('b'),
      a = (tau * k) / n + 0.12 * sin(k * 51),
      z = 1.3 + 1.1 * cos(k * 13),
      v = span * (0.43 + 0.55 * (1 + sin(k * 29)) * 0.5),
      color = f[k % 3];
    p.style.cssText =
      'position:absolute;pointer-events:none;z-index:5;left:50%;top:50%;width:' +
      z +
      'px;height:' +
      z * 3 +
      'px;background:' +
      color +
      ';box-shadow:0 0 7px ' +
      color +
      ';border-radius:55%;opacity:0';
    host.appendChild(p);
    const frames = Array.from({ length: 19 }, (_, j) => {
      const t = j / 18,
        d = v * (1 - (1 - t) ** 2);
      return {
        transform:
          'translate3d(' +
          d * cos(a) +
          'px,' +
          (d * sin(a) + t * t * span * 0.38) +
          'px,' +
          sin(k) * d * 0.5 +
          'px) rotate(' +
          (a + 1.57 + t * 1.2) +
          'rad) rotateY(' +
          t * 6 +
          'rad)',
        opacity: j ? 1 - t : 0,
      };
    });
    p.animate(frames, {
      duration: 700 + 250 * cos(k * 4),
      delay: delay + Math.abs(60 * sin(k)),
    }).onfinish = () => p.remove();
  }
}
function release(scene, r) {
  scene.traverse((o) => {
    o.geometry?.dispose();
    for (const m of [o.material].flat()) {
      m?.map?.dispose();
      m?.dispose();
    }
  });
  scene.environment?.dispose();
  r.dispose();
  r.forceContextLoss();
}
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { FontLoader } from 'three/examples/jsm/loaders/FontLoader.js';
import { TextGeometry } from 'three/examples/jsm/geometries/TextGeometry.js';
import data from 'three/examples/fonts/helvetiker_bold.typeface.json';
const font = new FontLoader().parse(data),
  pi = Math.PI,
  cl = (x) => Math.min(1, Math.max(0, x)),
  ease = (x) => 1 - (1 - cl(x)) ** 4;
export function winning(el, value, epoch) {
  const k = 7;
  const W = el.clientWidth,
    H = el.clientHeight,
    h = (10 * H) / W,
    compact = 1,
    jack = [2, 34, 35].includes(k);
  const r = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  r.setSize(Math.min(1260, W * 2.2), (Math.min(1260, W * 2.2) * H) / W, false);
  el.prepend(r.domElement);
  const scene = new T.Scene(),
    cam = new T.PerspectiveCamera((2 * Math.atan(h / 44) * 180) / pi, W / H, 0.1, 120);
  cam.position.z = 22;
  const env = new T.PMREMGenerator(r);
  scene.environment = env.fromScene(new RoomEnvironment(), 0.04).texture;
  env.dispose();
  const mat = (color, metalness = 0.68, roughness = 0.23) =>
    new T.MeshStandardMaterial({ color, metalness, roughness });
  const light = (color) => new T.MeshBasicMaterial({ color }),
    steel = mat(0xc6d8ec, 0.94, 0.16),
    gun = mat(0x283e5a),
    ink = mat(0x071129),
    blue = mat(0x0757de),
    cyan = light(0x5ceaff),
    frost = light(0xf1fcff),
    white = mat(0xf0f8ff, 0.32, 0.2),
    navy = mat(0x0c2853);
  const key = new T.DirectionalLight(0xf9fdff, 2),
    side = new T.PointLight(0x009aff, 36, 18);
  key.position.set(-4, 8, 8);
  scene.add(key, side, new T.HemisphereLight(0xc4deff, 0x284bb5, 1.05));
  const put = (p, o, x = 0, y = 0, z = 0) => {
    p.add(o);
    o.position.set(x, y, z);
    return o;
  };
  const group = (p, ...a) => put(p, new T.Group(), ...a),
    mesh = (p, g, m, ...a) => put(p, new T.Mesh(g, m), ...a);
  const motions = [],
    each = (n, f) => Array.from({ length: n }, (_, j) => f(j, (j * tau) / n));
  function type(p, str, width, y, z = 0, start = 0, tilt = 0) {
    const g = new TextGeometry(str, {
      font,
      size: 1,
      depth: 0.29,
      curveSegments: 9,
      bevelEnabled: true,
      bevelThickness: 0.047,
      bevelSize: 0.021,
      bevelSegments: 4,
    });
    g.center();
    g.computeBoundingBox();
    const f = width / g.boundingBox.max.x / 2;
    const verts = g.getAttribute('position'),
      rgb = [];
    for (let m = 0; m < verts.count; m++) {
      let u = cl(0.48 + verts.getY(m) / 1.14);
      rgb.push(0.26 + 0.71 * u, 0.52 + 0.48 * u, 0.83 + 0.17 * u);
    }
    g.setAttribute('color', new T.Float32BufferAttribute(rgb, 3));
    const face = new T.MeshBasicMaterial({ vertexColors: true });
    const obj = mesh(p, g, [face, mat(0x527ca8, 0.84, 0.24)], 0, y, z);
    obj.rotation.z = tilt;
    motions.push((t) => {
      const a = ease((t - start) / 0.77);
      obj.visible = a > 0;
      obj.scale.set(f * a, f * a * 0.97, f * a);
      obj.rotation.x = -0.21 + 1.37 * (1 - a);
      obj.position.y = y + (1 - a) * 1.7;
      obj.rotation.y = 0.12 * sin(t * 1.4) + 0.4 * (1 - a);
    });
    return obj;
  }
  const cy = -h * 0.31;
  const core = group(scene, 0, cy);
  core.scale.setScalar(compact);
  function chipFace(j) {
    let c = document.createElement('canvas');
    c.width = c.height = 512;
    let g = c.getContext('2d');
    g.translate(256, 256);
    let base = ['#0856c0', '#e3eefb', '#081839'][j],
      edge = j === 1 ? '#103265' : '#e0f7ff';
    g.fillStyle = base;
    g.fillRect(-256, -256, 512, 512);
    each(12, () => {
      g.fillStyle = edge;
      g.fillRect(-25, -256, 50, 53);
      g.fillRect(-3, -199, 6, 25);
      g.rotate(pi / 6);
    });
    for (const rr of [201, 172, 162, 114]) {
      g.strokeStyle = edge;
      g.lineWidth = rr === 172 ? 6 : 2;
      g.beginPath();
      g.arc(0, 0, rr, 0, tau);
      g.stroke();
    }
    g.fillStyle = edge;
    g.textAlign = 'center';
    g.font = 'bold 184px serif';
    g.fillText('♠', 0, 56);
    g.font = 'bold 27px Arial';
    for (const char of 'SMARTER.POKER • SMARTER.POKER • ') {
      g.fillText(char, 0, -129);
      g.rotate(tau / 32);
    }
    let tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    return new T.MeshStandardMaterial({ map: tex, metalness: 0.28, roughness: 0.44 });
  }
  const faces = [0, 1, 2].map(chipFace),
    chipGeo = new T.CylinderGeometry(1, 1, 0.235, 48);
  const chip = (p, j) => mesh(p, chipGeo, [[blue, white, gun][j], faces[j], faces[j]]);
  const lane = group(scene, 0, 0);
  const bank = each(18, (j) => {
    let o = chip(lane, j % 3);
    o.scale.setScalar(0.28 * compact);
    return o;
  });
  const avatar = el.parentElement.querySelector('.seat__avatar');
  motions.push((t) => {
    if (t < 1.8) {
      const box = el.getBoundingClientRect(),
        seat = avatar?.getBoundingClientRect();
      const depth = 22.65 / 22;
      const x = seat ? (seat.left + seat.width / 2 - box.left) / box.width - 0.5 : 0;
      const y = seat?.height ? 0.5 - (seat.top + seat.height / 2 - box.top) / box.height : 0.02;
      lane.position.set(x * 10 * depth, y * h * depth, -0.65);
    }
    bank.forEach((o, j) => {
      const a = cl((t - 0.18 - j * 0.037) / 0.89);
      o.visible = a > 0 && a < 1;
      o.position.set(0, 4.9 * compact * (1 - a), 0);
      o.rotation.set(a * 6, j, a * 3);
    });
  });
  const win = type(core, value, Math.min(4.4, 0.52 * value.length), 2.42, 0, 0.72);
  motions.push((t) => {
    if (t >= 1.85) {
      win.scale.multiplyScalar(1 - ease((t - 1.85) / 0.39));
      win.visible = t < 2.24;
    }
  });
  let id = 0;
  function frame(now) {
    const t = Math.max(0, (now - epoch) / 1000);
    motions.forEach((f) => f(t));
    r.render(scene, cam);
    if (t < 2.24) id = requestAnimationFrame(frame);
  }
  frame(performance.now());
  return () => {
    cancelAnimationFrame(id);
    release(scene, r);
    r.domElement.remove();
  };
}
/** Half the thickness of a dealt card's body, and where its printed back sits. */
export const DEAL_CARD = { bodyFront: 0.625, back: 0.66 };
/**
 * The deal's lens. One world unit at z = 0 is one felt pixel, so a card aimed at
 * a seat lands on it, whatever the deal's speed. `near` keeps enough depth
 * precision to tell a card's back from its body; at 1 every landed card was
 * drawn as a bright blank rectangle. tests/unit/dealCamera.test.ts proves both.
 */
export function dealCamera(w, h) {
  const cam = new T.PerspectiveCamera(33, w / h, 50, 4000);
  cam.position.z = h / (2 * Math.tan((33 * Math.PI) / 360));
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  return cam;
}
export function pitch(host, { cards: seats, flightMs }, textureFile, epoch) {
  const w = host.clientWidth,
    h = host.clientHeight;
  const unit = Math.min(w / 425, h / 730);
  let active = true,
    id = 0;
  const r = new T.WebGLRenderer({ alpha: true, antialias: true });
  r.setPixelRatio(Math.min(devicePixelRatio, 2));
  r.setSize(w, h, false);
  host.append(r.domElement);
  const s = new T.Scene(),
    cam = dealCamera(w, h);
  const light = new T.DirectionalLight(0xe5f3ff, 1.38);
  light.position.set(-0.5, 0.6, 1);
  s.add(light, new T.AmbientLight(0xe1edff, 1.08));
  const glint = new T.PointLight(0x9edaff, 12000, 470);
  glint.position.set(0, h * 0.25, 130);
  s.add(glint);
  const loader = new T.TextureLoader();
  const texture = loader.load(textureFile, () => {
    if (active) start();
  });
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = Math.min(8, r.capabilities.getMaxAnisotropy());
  const top = new T.MeshPhongMaterial({
    map: texture,
    shininess: 48,
    specular: 0x485471,
    side: T.DoubleSide,
  });
  const CW =
      parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--da-card-width')) ||
      22,
    CH = CW * 1.4;
  const geo = new T.PlaneGeometry(CW, CH, 12, 20);
  const bound = new T.BoxGeometry(CW + 0.9, CH + 0.9, DEAL_CARD.bodyFront * 2);
  const paper = new T.MeshStandardMaterial({ color: 0xe4efff, roughness: 0.62 });
  const ox = (seats[0].originX / 100 - 0.5) * w,
    oy = (0.5 - seats[0].originY / 100) * h;
  const plate = new T.Group();
  plate.position.set(ox, oy, 0);
  s.add(plate);
  for (let j = 0; j < 18; j++) {
    const card = new T.Mesh(
      bound,
      j % 3 === 0 ? paper : new T.MeshStandardMaterial({ color: 0x758dac })
    );
    card.position.set(0.26 * (j - 18), -0.42 * (j - 18), j * 0.65);
    plate.add(card);
  }
  const face = new T.Mesh(geo, top);
  face.position.z = 12;
  plate.add(face);
  plate.rotation.z = -0.125;
  const shade = document.createElement('canvas');
  shade.width = shade.height = 256;
  const g = shade.getContext('2d');
  g.shadowColor = '#000';
  g.shadowBlur = 22;
  g.fillRect(25, 25, 206, 206);
  const smap = new T.CanvasTexture(shade);
  const batch = [];
  for (let j = 0; j < seats.length; j++) {
    const second = seats
        .slice(0, j)
        .some((c) => c.targetX === seats[j].targetX && c.targetY === seats[j].targetY)
        ? 1
        : -1,
      angle = 0;
    const endX = (seats[j].targetX / 100 - 0.5) * w,
      endY = (0.5 - seats[j].targetY / 100) * h;
    const shadow = new T.Mesh(
      new T.PlaneGeometry(CW * 1.46, CH * 1.46),
      new T.MeshBasicMaterial({ map: smap, transparent: true, opacity: 0.52, depthWrite: false })
    );
    const card = new T.Group(),
      stock = new T.Mesh(bound, paper),
      back = new T.Mesh(geo.clone(), top);
    back.position.z = DEAL_CARD.back;
    card.add(back, stock);
    s.add(card, shadow);
    batch.push({ card, back, shadow, endX, endY, second, angle });
  }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function start() {
    host.classList.add('motion-loaded');
    function frame(now) {
      const dt = now - epoch;
      batch.forEach(({ card, shadow, back, endX, endY, second, angle }, j) => {
        const t = Math.min(1, (dt - seats[j].delay) / flightMs);
        card.visible = shadow.visible =
          t >= 0 && dt - seats[j].delay < flightMs + 70 && (!reduced || t === 1);
        if (!card.visible) return;
        const u = 1 - (1 - t) ** 1.58,
          arc = Math.sin(Math.PI * t),
          curve = (endX > 0 ? 1 : -1) * arc;
        const x = ox * (1 - u) + endX * u + curve * CW * 0.48,
          y = oy * (1 - u) + endY * u + arc * CH * 0.22,
          z = (1 - u) * 16 + arc * unit * (38 + (j % 3) * 5) + (second + 1) * 1.45;
        card.position.set(x, y, z + 1);
        card.rotation.set(
          arc * (0.26 + (endY / h) * 0.5),
          curve * 0.63,
          -0.125 * (1 - u) - second * u * 0.19 + curve * 0.91
        );
        const a = back.geometry.attributes.position;
        for (let p = 0; p < a.count; p++) a.setZ(p, arc * unit * 2 * (a.getY(p) / CH + 0.5) ** 2);
        a.needsUpdate = true;
        back.geometry.computeVertexNormals();
        shadow.position.set(x + arc * 11, y - arc * 26 - 4, -2);
        shadow.rotation.z = card.rotation.z;
        shadow.material.opacity = 0.55 - 0.39 * arc;
        shadow.scale.setScalar(1 + arc * 0.45);
      });
      plate.position.z = -Math.min(8, dt / 130);
      r.render(s, cam);
      if (dt < seats[seats.length - 1].delay + flightMs + 75) id = requestAnimationFrame(frame);
    }
    frame(performance.now());
  }
  return () => {
    active = false;
    cancelAnimationFrame(id);
    s.traverse((o) => {
      o.geometry?.dispose();
      o.material?.dispose();
    });
    texture.dispose();
    smap.dispose();
    r.dispose();
    r.forceContextLoss();
    r.domElement.remove();
  };
}
