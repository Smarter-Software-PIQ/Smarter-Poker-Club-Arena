import * as T from 'three';
import { FontLoader } from 'three/examples/jsm/loaders/FontLoader.js';
import { TextGeometry } from 'three/examples/jsm/geometries/TextGeometry.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import bold from './bbj-black.json';
import text from './bbj-label.json';
export async function create(input, assets, surface) {
  const heavy = new FontLoader().parse(bold),
    small = new FontLoader().parse(text);
  const pi = Math.PI,
    tau = 2 * pi,
    { sin, cos } = Math,
    cl = (x) => Math.min(1, Math.max(0, x)),
    e = (x) => cl(x) ** 2 * (3 - 2 * cl(x)),
    o = (x) => 1 - (1 - cl(x)) ** 4,
    mix = (a, b, t) => a + (b - a) * t;
  const w = 1080,
    h = 1920;
  const r = new T.WebGLRenderer({
    ...(surface ? { canvas: surface } : {}),
    antialias: true,
    preserveDrawingBuffer: true,
    powerPreference: 'high-performance',
  });
  r.setSize(w, h, false);
  r.toneMapping = T.ACESFilmicToneMapping;
  r.toneMappingExposure = 1.12;
  const sc = new T.Scene(),
    cam = new T.PerspectiveCamera(56, w / h, 0.08, 150);
  const V = (...a) => new T.Vector3(...a),
    put = (p, b, x = 0, y = 0, z = 0) => {
      p.add(b);
      b.position.set(x, y, z);
      return b;
    },
    group = (p, ...a) => put(p, new T.Group(), ...a),
    mesh = (p, geo, m, ...a) => put(p, new T.Mesh(geo, m), ...a);
  const each = (n, f) => Array.from({ length: n }, (_, i) => f(i, (i * tau) / n)),
    mat = (color, metalness = 0.75, roughness = 0.24) =>
      new T.MeshStandardMaterial({ color, metalness, roughness }),
    lit = (color, p = 1) =>
      new T.MeshBasicMaterial({ color: new T.Color(color).multiplyScalar(p) });
  const steel = mat(0xe0edff, 0.97, 0.146),
    dark = mat(0x10243d, 0.9, 0.19),
    blue = mat(0x064ab4, 0.63, 0.24),
    satin = mat(0x5c7899, 0.92, 0.3),
    black = mat(0x030914, 0.38, 0.37),
    ice = lit(0x76dcff, 2.4),
    spark = lit(0xfafdff, 3.6),
    cobalt = lit(0x0066ff, 1.6);
  function texture(W, H, paint) {
    let c = surface ? new OffscreenCanvas(W, H) : document.createElement('canvas');
    c.width = W;
    c.height = H;
    paint(c.getContext('2d'), W, H);
    const t = new T.CanvasTexture(c);
    t.colorSpace = T.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  }
  let env = texture(2048, 1024, (g, W, H) => {
    const grad = g.createLinearGradient(0, 0, 0, H);
    [
      '#071122',
      '#bcdffc',
      '#263b59',
      '#6092c4',
      '#f9fcff',
      '#010811',
      '#061322',
      '#365375',
      '#00020b',
    ].forEach((c, j) => grad.addColorStop([0, 0.18, 0.29, 0.37, 0.42, 0.46, 0.61, 0.8, 1][j], c));
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);
    each(52, (j) => {
      g.fillStyle = ['#fff', '#070f1a', '#6acfff', '#032b78', '#b3d4f7'][j % 5];
      g.fillRect(
        (j * 133) % W,
        150 + ((j * 91) % 310),
        7 + ((j * 71) % 85),
        135 + ((j * 37) % 450)
      );
    });
  });
  env.mapping = T.EquirectangularReflectionMapping;
  sc.environment = env;
  sc.environmentIntensity = 1.4;
  sc.fog = new T.FogExp2(0x020819, 0.014);
  const key = put(sc, new T.DirectionalLight(0xe9f8ff, 2.44), -3, 5, 6),
    sweep = put(sc, new T.PointLight(0xc8edff, 55, 19)),
    rim = put(sc, new T.PointLight(0x147aff, 190, 30));
  const ring = (p, R, d, z, m, arc = tau) =>
    mesh(p, new T.TorusGeometry(R, d, 8, Math.ceil((112 * arc) / tau), arc), m, 0, 0, z);
  const disc = (p, R, d, z, m, n = 112) => {
    let x = mesh(p, new T.CylinderGeometry(R, R, d, n), m, 0, 0, z);
    x.rotation.x = pi / 2;
    return x;
  };
  const box = (p, x, y, z, W, H, D, m, B = 0) =>
    mesh(p, B ? new RoundedBoxGeometry(W, H, D, 2, B) : new T.BoxGeometry(W, H, D), m, x, y, z);
  function batch(p, geo, m, arr) {
    let a = new T.InstancedMesh(geo, m, arr.length);
    put(p, a);
    arr.forEach(([x, y, z, ang = 0, F = 1], j) => {
      let obj = new T.Object3D();
      obj.position.set(x, y, z);
      obj.rotation.z = ang;
      obj.scale.setScalar(F);
      obj.updateMatrix();
      a.setMatrixAt(j, obj.matrix);
    });
    return a;
  }
  function ticks(p, R, z, n, W, H, m) {
    return batch(
      p,
      new T.BoxGeometry(W, H, 0.052),
      m,
      each(n, (j, a) => [R * cos(a), R * sin(a), z, a])
    );
  }
  const glowTex = texture(128, 128, (g) => {
    let b = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    [
      [0, '#fff'],
      [0.07, '#ffffffce'],
      [0.2, '#ffffff42'],
      [0.58, '#ffffff0d'],
      [1, '#ffffff00'],
    ].forEach(([x, c]) => b.addColorStop(x, c));
    g.fillStyle = b;
    g.fillRect(0, 0, 128, 128);
  });
  function glow(p, x, y, z, size, c = 0x48aaff) {
    const a = put(
      p,
      new T.Sprite(
        new T.SpriteMaterial({
          map: glowTex,
          color: c,
          transparent: true,
          blending: T.AdditiveBlending,
          depthWrite: false,
          toneMapped: false,
        })
      ),
      x,
      y,
      z
    );
    a.scale.set(size, size, 1);
    return a;
  }
  function flare(p, x, y, z, size) {
    let a = group(p, x, y, z);
    glow(a, 0, 0, 0, size * 1.7);
    glow(a, 0, 0, 0.01, size * 0.44, 0xffffff);
    let l = glow(a, 0, 0, 0.02, 1, 0x83cfff);
    l.scale.set(size * 4.3, 0.05 * size, 1);
    let v = glow(a, 0, 0, 0.02, 1, 0xffffff);
    v.scale.set(0.041 * size, size, 1);
    return a;
  }
  function lamps(p, R, z, n, col = spark, d = 0.082) {
    batch(
      p,
      new T.SphereGeometry(d, 10, 8),
      col,
      each(n, (j, a) => [R * cos(a), R * sin(a), z])
    );
    batch(
      p,
      new T.TorusGeometry(d * 1.19, d * 0.24, 4, 12),
      steel,
      each(n, (j, a) => [R * cos(a), R * sin(a), z - 0.012])
    );
  }
  const gemMat = mat(0xc6f1ff, 0.93, 0.047);
  gemMat.flatShading = true;
  const gem = new T.LatheGeometry(
    [
      [0, -0.62],
      [0.93, 0],
      [0.93, 0.12],
      [0.61, 0.53],
      [0, 0.53],
    ].map((a) => new T.Vector2(...a)),
    9
  );
  function spade(p, f, z, m) {
    const g = new T.Shape();
    g.moveTo(0, 1.2);
    g.bezierCurveTo(0.29, 0.8, 1.11, 0.29, 1.02, -0.27);
    g.bezierCurveTo(0.92, -0.89, 0.27, -0.82, 0.071, -0.43);
    g.quadraticCurveTo(0.13, -0.93, 0.5, -1.04);
    g.lineTo(-0.5, -1.04);
    g.quadraticCurveTo(-0.13, -0.93, -0.071, -0.43);
    g.bezierCurveTo(-0.27, -0.82, -0.92, -0.89, -1.02, -0.27);
    g.bezierCurveTo(-1.11, 0.29, -0.29, 0.8, 0, 1.2);
    const a = mesh(
      p,
      new T.ExtrudeGeometry(g, {
        depth: 0.135,
        bevelThickness: 0.05,
        bevelSize: 0.04,
        bevelSegments: 5,
        curveSegments: 24,
      }),
      m,
      0,
      0,
      z
    );
    a.scale.setScalar(f);
    return a;
  }
  const face = mat(0xf8fbff, 0.29, 0.19),
    glacial = mat(0xb0e5ff, 0.57, 0.2);
  face.emissive.setHex(0x8297b9);
  glacial.emissive.setHex(0x043168);
  const phase = { value: 0 };
  for (const m of [face, glacial])
    m.onBeforeCompile = (shader) => {
      shader.uniforms.phase = phase;
      shader.vertexShader =
        'varying vec3 loc;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\n loc=position;'
        );
      shader.fragmentShader =
        'uniform float phase; varying vec3 loc;\n' +
        shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          `float Y=loc.y+.04*loc.x;float spec=pow(max(0.,cos(Y*7.+phase*.96+loc.x*1.4)),18.);outgoingLight*=.48+1.08*smoothstep(-.28,.3,Y)+.58*exp(-pow(abs(Y+.3)*14.,2.));outgoingLight+=vec3(.48,.77,1.)*spec*.67;
 #include <opaque_fragment>`
        );
    };
  const cache = new Map();
  function glyph(ch, slim) {
    let num = '0123456789+,'.includes(ch);
    let id = ch + slim;
    if (cache.has(id)) return cache.get(id);
    let g = new TextGeometry(ch, {
      font: slim || num ? small : heavy,
      size: 1,
      depth: slim ? 0.046 : 0.126,
      curveSegments: 12,
      bevelEnabled: true,
      bevelThickness: slim ? 0.006 : 0.016,
      bevelSize: slim ? 0.003 : 0.006,
      bevelSegments: 4,
    });
    g.computeBoundingBox();
    let b = g.boundingBox;
    let width = b.max.x - b.min.x;
    g.translate(-(b.max.x + b.min.x) / 2, -(slim || num ? 0.36 : 0.395), 0);
    let res = { g, width };
    cache.set(id, res);
    return res;
  }
  function words(p, txt, y, z, width, ht, material = face, slim = false, tracking = 0.048) {
    const root = group(p, 0, y, z),
      chars = [];
    let x = 0;
    for (let ch of txt) {
      if (ch === ' ') {
        x += slim ? 0.43 : 0.19;
        continue;
      }
      let { g, width: L } = glyph(ch, slim),
        o = group(root, x + L / 2, 0, 0);
      chars.push(o);
      mesh(o, g, [material, steel]);
      if (!slim) {
        mesh(o, g, [sapphire, sapphire], 0, -0.061, -0.135);
        mesh(o, g, [sapphire, steel], 0, -0.072, -0.189);
      }
      x += L + tracking + (ch === '+' ? 0.062 : 0);
    }
    x -= tracking;
    for (let a of chars) a.position.x -= x / 2;
    root.scale.set(width / x, ht / (slim ? 0.71 : 0.79), ht / 0.76);
    return { root, chars };
  }
  const stage = group(sc);
  function token(c, d) {
    const t = texture(384, 384, (g) => {
      g.translate(192, 192);
      g.fillStyle = c;
      g.fillRect(-192, -192, 384, 384);
      each(12, () => {
        g.fillStyle = d;
        g.fillRect(-19, -193, 38, 44);
        g.fillRect(-2, -147, 4, 11);
        g.rotate(tau / 12);
      });
      for (let n of [148, 133, 89, 84]) {
        g.beginPath();
        g.arc(0, 0, n, 0, tau);
        g.strokeStyle = d;
        g.lineWidth = n === 133 ? 5 : 2;
        g.stroke();
      }
      g.fillStyle = d;
      g.font = 'bold 145px serif';
      g.textAlign = 'center';
      g.fillText('♠', 0, 44);
      g.font = 'bold 22px Arial';
      for (let a of 'SMARTER.POKER • SMARTER.POKER • ') {
        g.fillText(a, 0, -102);
        g.rotate(tau / 32);
      }
    });
    const edge = texture(512, 48, (g) => {
      g.fillStyle = c;
      g.fillRect(0, 0, 512, 48);
      g.fillStyle = d;
      each(12, (i) => g.fillRect((i * 512) / 12, 0, 16, 48));
      g.fillStyle = '#ffffff66';
      g.fillRect(0, 0, 512, 6);
      g.fillRect(0, 42, 512, 6);
    });
    const f = new T.MeshStandardMaterial({ map: t, metalness: 0.37, roughness: 0.31 });
    return [new T.MeshStandardMaterial({ map: edge }), f, f];
  }
  const tokens = [
    token('#014cbe', '#fcfeff'),
    token('#ebf7ff', '#06459c'),
    token('#091427', '#8ac6ff'),
  ];
  const chipG = new T.CylinderGeometry(1, 1, 0.249, 36);
  let seed = 71;
  const rnd = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  const sky = texture(2048, 2048, (g, w, h) => {
    g.fillStyle = '#010412';
    g.fillRect(0, 0, w, h);
    each(550, (i) => {
      let x = rnd() * w,
        y = rnd() * h,
        d = 20 + rnd() * 230,
        f = g.createRadialGradient(x, y, 0, x, y, d);
      f.addColorStop(0, '#11499711');
      f.addColorStop(1, '#03092000');
      g.fillStyle = f;
      g.fillRect(x - d, y - d, d * 2, d * 2);
    });
    each(4800, () => {
      g.fillStyle = 'rgba(146,211,255,' + rnd() * 0.65 + ')';
      g.fillRect(rnd() * w, rnd() * h, 1 + rnd(), 1 + rnd());
    });
  });
  mesh(stage, new T.PlaneGeometry(58, 58), new T.MeshBasicMaterial({ map: sky }), 0, 0, -30);
  const pyro = [
    [-0.35, -4, 6.3, 8, 0],
    [-0.27, 4.3, 5.6, 8, 1],
    [-0.09, -0.4, 5.4, 8, 2],
    [-0.16, 3, -5.7, 6, 1],
    [-0.22, -4.9, -4, 5, 0],
    [1.11, 5.7, 8.3, 5, 0],
    [1.39, -6, 9, 6, 1],
    [1.95, 0, 8.4, 6, 2],
    [2.25, 5, -3, 6, 0],
    [2.47, -5, -5.6, 6, 1],
    [3.23, -5, 6.5, 5, 1],
    [3.48, 4.8, 7, 5, 2],
    [4, -6, 1, 5, 0],
    [4.12, 6, -1, 6, 1],
    [4.63, 0, 9, 7, 0],
    [5.16, -5, -5.3, 7, 1],
    [5.19, 5, -5, 7, 2],
    [5.62, 0, 6, 9, 1],
    [6.18, -5, 8, 5, 2],
    [6.56, 5, 9, 7, 0],
    [7.08, 5, -3, 6, 1],
    [7.45, -5, -3, 5, 0],
    [7.95, 0, 9, 7, 2],
    [8.09, -5, 9.6, 8, 1],
    [8.26, 5.2, 9.5, 7, 0],
    [8.58, -6, -5, 6, 0],
    [8.66, 6, -5, 7, 1],
    [9.16, 0.1, 10, 5, 1],
    [9.57, -6, 6, 4, 2],
    [9.81, 6, 6, 5, 2],
  ];
  const sprays = pyro.map(([when, x, y, rad, col], k) => {
    const g = new T.BufferGeometry(),
      data = [],
      tail = [];
    for (let i = 0; i < 184; i++) {
      let a = i * 2.39996,
        z = 2 * rnd() - 1,
        v = Math.sqrt(1 - z * z),
        speed = rad * (0.48 + 0.52 * rnd() ** 0.5),
        life = 1.37 + rnd() * 0.99;
      for (let j = 0; j < 46; j++) {
        data.push(v * cos(a) * speed, v * sin(a) * speed, speed * z * 0.64);
        tail.push((j / 45) ** 1.5, life, rnd());
      }
    }
    g.setAttribute('position', new T.Float32BufferAttribute(data, 3));
    g.setAttribute('tail', new T.Float32BufferAttribute(tail, 3));
    let m = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      uniforms: {
        age: { value: 0 },
        pixels: { value: w },
        paint: { value: [V(0.08, 0.35, 1), V(0.62, 0.88, 1), V(1, 0.93, 0.79)][col] },
      },
      vertexShader: `uniform float age,pixels;attribute vec3 tail;varying float alpha,heat;
 void main(){
 float t=max(0.,age-tail.x*.69);float f=1.-exp(-t*2.2);
 vec3 p=position*f; p.y-=t*t*1.18; p+=tail.x*vec3(tail.z-.5,sin(tail.z*18.),0.)*.11;
 vec4 loc=modelViewMatrix*vec4(p,1.);gl_Position=projectionMatrix*loc;
 heat=exp(-tail.x*21.);alpha=(1.-smoothstep(.21,tail.y,age))*(.15+.85*tail.z)*exp(-tail.x*1.84)*step(.003,t);
 gl_PointSize=clamp(pixels*.203*(.38+heat*.66+tail.z*.52)/(-loc.z),1.,15.);
 }`,
      fragmentShader: `varying float alpha,heat;uniform vec3 paint;void main(){float f=max(0.,1.-2.*length(gl_PointCoord-.5));gl_FragColor=vec4(mix(paint,vec3(1.),heat*.53),alpha*f*f*3.9);}`,
    });
    let z = -7 - (k % 3),
      b = put(stage, new T.Points(g, m), x, y, z);
    b.frustumCulled = false;
    let a = flare(stage, x, y, z + 0.4, rad * 0.91),
      h = glow(stage, x, y, z, rad * 2.8, 0x105aff);
    return (t) => {
      let u = t - when;
      a.visible = h.visible = b.visible = u >= 0 && u < 2.44;
      m.uniforms.age.value = u;
      a.scale.setScalar(1.5 * Math.exp(-u * 6));
      h.material.opacity = 1.36 * Math.exp(-u * 1.77);
    };
  });
  const light = glow(stage, 0, 0, -5, 22, 0x0047ad);
  light.material.opacity = 0.76;
  const title = group(stage),
    pot = group(stage),
    mine = group(stage),
    brand = group(stage);
  const sapphire = mat(0x0542d7, 0.76, 0.115),
    ink = mat(0x041960, 0.61, 0.18),
    rimlight = lit(0x86ccff, 1.6);
  sapphire.emissive.setHex(0x0026cc);
  const sign = group(title, 0, -0.21, -0.49),
    anim = [];
  function pathOf(pts, closed = true) {
    return new T.CatmullRomCurve3(
      pts.map(([x, y]) => V(x, y, 0)),
      closed,
      'centripetal'
    );
  }
  function tube(p, path, d, z, m) {
    return mesh(
      p,
      new T.TubeGeometry(path, Math.ceil(path.getLength() * 16), d, 10, path.closed),
      m,
      0,
      0,
      z
    );
  }
  function plaque(p, pts) {
    let path = pathOf(pts),
      outline = new T.Shape(path.getSpacedPoints(290).map((v) => new T.Vector2(v.x, v.y)));
    mesh(
      p,
      new T.ExtrudeGeometry(outline, {
        depth: 0.38,
        bevelSize: 0.069,
        bevelThickness: 0.08,
        bevelSegments: 5,
      }),
      ink,
      0,
      0,
      -0.47
    );
    tube(p, path, 0.244, -0.18, sapphire);
    tube(p, path, 0.203, 0.008, steel);
    tube(p, path, 0.154, 0.095, ink);
    bulbs(p, path, 0.223, 0.305, 0.096);
    return path;
  }
  function bulbs(p, path, z, sep, size) {
    let n = Math.ceil(path.getLength() / sep),
      pts = each(n, (i) => {
        let b = path.getPointAt(i / n);
        return [b.x, b.y, z];
      });
    batch(p, new T.TorusGeometry(size * 1.21, size * 0.216, 6, 16), steel, pts);
    let m = new T.MeshBasicMaterial({ toneMapped: false }),
      lights = batch(p, new T.SphereGeometry(size, 16, 10), m, pts),
      c = new T.Color();
    const main = path.closed && n > 64;
    const count = main ? 4 : 2;
    const bulbsFX = pts.map(([x, y], i) => {
      const halo = glow(p, x, y, z + 0.123, size * 9.4, 0x58abff);
      const core = glow(p, x, y, z + 0.127, size * 4, 0xfffaff);
      return { halo, core };
    });
    const heads = each(count, (i) => flare(p, 0, 0, z + 0.15, main ? 1 : 0.78));
    anim.push((t) => {
      const burst = [0.07, 2.78, 5.83, 8.17].reduce(
        (s, u) => s + Math.exp(-(((t - u) / 0.146) ** 2)),
        0
      );
      const phase = (main ? 1 : -1) * (1.91 * t + 0.075 * sin(t * 4)) + (main ? 0 : 0.39);
      for (let j = 0; j < n; j++) {
        const a = ((((j * count) / n - phase) % 1) + 1) % 1;
        const d = Math.min(a, (1 - a) * 0.52);
        const pulse = Math.exp(-((d / 0.129) ** 2));
        const strength = cl(0.134 + 0.86 * pulse + 0.53 * burst);
        const { halo, core } = bulbsFX[j];
        halo.material.opacity = 0.105 + 1.75 * pulse + 0.58 * burst;
        core.material.opacity = 0.04 + 0.94 * pulse + 0.38 * burst;
        lights.setColorAt(
          j,
          c.setRGB(
            0.014 + 1.72 * strength ** 2,
            0.039 + 1.49 * strength ** 1.6,
            0.085 + 1.54 * strength ** 1.38
          )
        );
      }
      lights.instanceColor.needsUpdate = true;
      heads.forEach((f, i) => {
        const u = ((((phase + i) / count) % 1) + 1) % 1;
        const v = path.getPointAt(u);
        f.position.set(v.x, v.y, z + 0.16);
        const edge = path.closed ? 1 : e(Math.min(u, 1 - u) * 10);
        f.scale.setScalar(edge * (0.69 + 0.46 * cl(cos(t * 8 + i * 2)) ** 4 + 0.48 * burst));
      });
    });
  }
  function mirror(a) {
    return a.concat(
      a
        .slice(1, -1)
        .reverse()
        .map(([x, y]) => [-x, y])
    );
  }
  const arch = group(sign, 0, 0.03, -0.37);
  plaque(
    arch,
    mirror([
      [0, 3.77],
      [0.8, 3.59],
      [1.26, 3.14],
      [1.86, 3.05],
      [2.45, 2.63],
      [3.3, 2.28],
      [3.61, 1.73],
      [0, 0.6],
    ])
  );
  for (let i = -4; i <= 4; i++) {
    let a = i * 0.32;
    let m = mesh(
      arch,
      new T.CylinderGeometry(0.32, 0.042, 1.52, 5),
      i % 2 ? sapphire : steel,
      1.12 * sin(a),
      1.53 + 1.12 * cos(a),
      0.012
    );
    m.rotation.z = -a;
  }
  const border = plaque(
    sign,
    mirror([
      [0, 2.15],
      [2.51, 2.13],
      [3.42, 2.04],
      [3.79, 1.8],
      [3.92, 1.12],
      [4.51, 0.79],
      [4.75, 0.3],
      [4.7, -1.26],
      [4.31, -1.96],
      [3.08, -2.09],
      [0, -2.12],
    ])
  );
  let rails = pathOf(
    [
      [-4.26, -2.02],
      [-3.61, -2.39],
      [0, -2.55],
      [3.61, -2.39],
      [4.26, -2.02],
    ],
    false
  );
  tube(sign, rails, 0.165, -0.12, steel);
  tube(sign, rails, 0.112, 0.007, ink);
  bulbs(sign, rails, 0.097, 0.286, 0.079);
  for (let i = 0; i < 100; i++) {
    const p = border.getPointAt(i / 100),
      v = V(p.x, p.y, 0),
      s = v.length();
    let b = box(
      sign,
      p.x * 0.5,
      p.y * 0.5,
      -0.02,
      s,
      0.11,
      0.044,
      i % 4 === 0 ? sapphire : i % 3 === 0 ? blue : dark
    );
    b.rotation.z = Math.atan2(p.y, p.x);
  }
  const rays = group(sign, 0, 0, 0.018);
  for (let i = 0; i < 48; i++) {
    const p = border.getPointAt(i / 48);
    let a = glow(rays, p.x * 0.87, p.y * 0.79, 0.084, 1.81, 0x0061ff);
    a.material.opacity = 1.5 + 0.64 * sin(i * 9);
  }
  for (let j = 0; j < 9; j++) {
    let p = glow(sign, (j - 4) * 0.91, -1.72, 0.196, 1.59, 0x005aff);
    anim.push((t) => (p.material.opacity = 0.85 + 0.65 * sin(3 * t + j * 2.3)));
  }
  for (let j = 0; j < 8; j++) {
    let p = flare(sign, (j - 3.5) * 0.87, 0.56, 0.171, 0.68);
    anim.push((t) => p.scale.setScalar(0.09 + 0.92 * cl(sin(3.1 * t - j * 0.8)) ** 10));
  }
  const verts = [];
  function tri(a, b, c) {
    verts.push(...a, ...b, ...c);
  }
  const rows = [
    [0.001, 0.49],
    [0.49, 0.48],
    [0.81, 0.26],
    [1, 0.09],
    [1, 0],
    [0.59, -0.438],
    [0.001, -1.14],
  ];
  function pt(r, j) {
    let a = (tau * (j + (r % 2) * 0.5)) / 16;
    return [rows[r][0] * cos(a), rows[r][1], rows[r][0] * sin(a)];
  }
  for (let j = 0; j < 16; j++)
    for (let k = 0; k < 6; k++) {
      tri(pt(k, j), pt(k, j + 1), pt(k + 1, j));
      tri(pt(k + 1, j), pt(k, j + 1), pt(k + 1, j + 1));
    }
  const rock = new T.BufferGeometry();
  rock.setAttribute('position', new T.Float32BufferAttribute(verts, 3));
  rock.computeVertexNormals();
  const crystal = new T.ShaderMaterial({
    side: T.DoubleSide,
    uniforms: { phase },
    vertexShader: `varying vec3 n,p,v;void main(){n=normalMatrix*normal;p=position;vec4 q=modelViewMatrix*vec4(position,1.);v=q.xyz;gl_Position=projectionMatrix*q;}`,
    fragmentShader: `varying vec3 n,p,v;uniform float phase;void main(){
vec3 a=reflect(normalize(v),normalize(n));float h=dot(a,vec3(9.,17.,6.))+phase*1.24;
float z=sin(h+dot(floor(4.*p),vec3(.3,.9,.62)))+.44*cos(12.*p.y+8.*p.x+phase);
float w=smoothstep(-.92,1.14,z);vec3 c=mix(vec3(.015,.048,.21),vec3(.35,.68,1.),w);
c=mix(c,vec3(1.),smoothstep(.52,1.17,z));c+=.47*pow(abs(cos(13.*p.y+19.*p.x-h)),18.);gl_FragColor=vec4(c,1.);}`,
  });
  function jewel(p, x, y, z, d) {
    let a = mesh(p, rock, crystal, x, y, z);
    a.scale.setScalar(d);
    return a;
  }
  const center = jewel(sign, 0, 3.02, 0.34, 0.693);
  const fire = flare(sign, 0, 3.38, 0.97, 1.37);
  anim.push((t) => {
    center.rotation.set(0.19 + 0.13 * sin(t * 3), t * 0.69, 0);
    fire.scale.setScalar(0.18 + 1.19 * cl(cos(4.1 * t)) ** 8);
    fire.position.x = sin(t * 3) * 0.48;
  });
  for (let j = 0; j < 48; j++) {
    let a = j * 2.4,
      b = j % 2 ? 1 : -1,
      s = 0.094 + 0.34 * Math.abs(cos(j * 8)) ** 6;
    let item = jewel(stage, 0, 0, 0, s);
    anim.push((t) => {
      let u = (t + 0.72 - j * 0.194) / 2.86;
      item.visible = u > 0 && u < 1;
      if (item.visible) {
        item.position.set(b * (4.57 + 0.81 * sin(a + u * 5)), 11 - 25 * u * u, 2.4 * sin(a));
        item.rotation.set(6 * u + a, 9 * u, a + 5 * u);
      }
    });
  }
  for (let [p, offset, y, at] of [
    [pot, 3.12, 1.49, 1.76],
    [mine, 3.18, 1.65, 4.56],
  ]) {
    for (let side of [-1, 1]) {
      let a = jewel(p, offset * side, y, 0.053, 0.233);
      anim.push((t) => {
        a.rotation.set(0.35, t * 1.82, 0);
        a.scale.setScalar(0.233 * e((t - at) / 0.45));
      });
    }
  }

  const bad = words(
    title,
    input.name === 'mini' ? 'MINI BAD BEAT' : 'BAD BEAT',
    1.043,
    0,
    6.91,
    0.965,
    face,
    false,
    0.048
  );
  const win = words(title, 'JACKPOT', -0.61, 0, 8.51, 1.88, face, false, 0.042);
  for (let q of [bad, win])
    q.chars.forEach((b, i) => {
      let a = i / (q.chars.length - 1) - 0.5;
      b.position.y -= 0.17 * a * a;
      b.rotation.z = -0.035 * a;
    });
  let tf = flare(title, -4, 0.45, 0.52, 1.4);
  const lt = words(pot, 'TOTAL PAYOUT', 1.49, 0, 5.2, 0.52, glacial, true, 0.12);
  const tot = words(pot, input.total, 0, 0, 7.36, 1.61, face, false, 0.046);
  const ls = words(mine, 'YOUR SHARE', 1.65, 0, 5.3, 0.56, glacial, true, 0.123);
  const amt = words(mine, input.share, 0, 0, 8.15, 1.87, face, false, 0.047);
  words(brand, 'SMARTER.POKER', 0, 0, 4.56, 0.34, face, true, 0.14);
  const soft = texture(256, 256, (g) => {
    let c = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    c.addColorStop(0, '#000518ff');
    c.addColorStop(0.53, '#000518f5');
    c.addColorStop(1, '#00051800');
    g.fillStyle = c;
    g.fillRect(0, 0, 256, 256);
  });
  const shades = [title, pot, mine].map((p, i) => {
    let a = mesh(
      p,
      new T.PlaneGeometry(i ? 14 : 16, 6.5),
      new T.MeshBasicMaterial({ map: soft, transparent: true, depthWrite: false }),
      0,
      i ? 0.55 : 0,
      -0.47
    );
    a.renderOrder = 3;
    return a;
  });
  const sparkles = [flare(pot, 0, 0, 0.64, 1.2), flare(mine, 0, 0, 0.68, 1.67)];
  const chips = each(342, (j) => {
    let b = mesh(stage, chipG, tokens[j % 3]),
      side = j % 2 ? 1 : -1,
      pop = j < 60,
      at = pop ? rnd() * 0.34 - 0.02 : 1.57 + rnd() * 7.88;
    let x = side * (4.68 + 1.65 * rnd()),
      z = rnd() * 6 - 1,
      vel = 2 * rnd(),
      s = 0.145 + 0.41 * rnd() ** 3;
    b.scale.setScalar(s);
    return (t) => {
      let u = (t - at) / 2.66;
      b.visible = u >= 0 && u < 1;
      if (!b.visible) return;
      let y = pop ? -3 + u * (24 + vel * 9) - 46 * u * u : 12 - 25 * u * u;
      let dx = pop ? x * (0.97 + 1.8 * u) : x + 0.51 * sin(j + u * 7);
      if (!pop && Math.abs(y) > 6)
        dx *= 1 - 0.85 * e((Math.abs(y) - 6) / 3) * Math.abs(sin(j * 17));
      b.position.set(dx * (1 - z / 19), y, z);
      b.rotation.set(12 * u + j * 1.79, u * 8 + j, j + u * 10);
    };
  });
  const snow = each(1300, (i) => [rnd() * 22 - 11, rnd() * 30 - 15, rnd() * 9 - 8]);
  const fog = new T.BufferGeometry();
  fog.setAttribute('position', new T.Float32BufferAttribute(snow.flat(), 3));
  const dust = put(
    stage,
    new T.Points(
      fog,
      new T.PointsMaterial({
        size: 0.062,
        color: 0x81ccff,
        transparent: true,
        map: glowTex,
        opacity: 0.8,
        depthWrite: false,
        blending: T.AdditiveBlending,
      })
    )
  );
  function reveal(q, t, a, delay, dir) {
    q.chars.forEach((b, i) => {
      let u = cl((t - a - delay * i) / 0.78),
        k = 1 - o(u);
      b.visible = u > 0;
      b.rotation.y = dir * 1.64 * k;
      b.rotation.x = 0.59 * k;
      b.position.y = -1.04 * k;
      b.position.z = -3 * k;
      b.scale.setScalar(1 - 0.38 * k + 0.055 * sin(7 * u) * (1 - u));
    });
  }
  function draw(t) {
    shades[0].material.opacity = 0.76;
    shades[1].material.opacity = 0.78 * e((t - 1.66) / 0.7);
    shades[2].material.opacity = 0.81 * e((t - 4.42) / 0.7);
    phase.value = t * 1.5;
    let rise = e((t - 1.32) / 1.23),
      two = e((t - 4.06) / 1.24),
      hold = e((t - 6.68) / 1.37);
    cam.position.set(
      -1.7 * cos(t * 1.15) * (1 - 0.89 * hold),
      0.3 * sin(t * 2),
      18.2 + 1.1 * rise + 1.35 * hold + 0.5 * sin(t * 1.3)
    );
    cam.lookAt(0, 0, 0);
    cam.rotateZ(0.038 * sin(t * 1.68) * (1 - hold));
    sc.environmentRotation.y = t * 0.46;
    sweep.position.set(5 * sin(t * 2.4), 3 * cos(t), 5);
    rim.position.set(1, 3, -1);
    title.position.set(0, -0.34 + 4.22 * rise + 0.93 * two, 1.03 * (1 - rise) - 1 * two);
    title.rotation.set(0.078 * (1 - rise), 0.15 * cos(2.17 * t) * (1 - 0.88 * hold), 0);
    title.scale.setScalar(
      0.918 + 0.038 * Math.exp(-4 * t) * cos(20 * t) - 0.078 * rise - 0.068 * two + 0.135 * hold
    );
    anim.forEach((f) => f(t));
    tf.position.x = -4.18 + 8.36 * cl(t / 1.46);
    tf.scale.setScalar(0.05 + 0.97 * sin(pi * cl(t / 1.46)));
    pot.position.set(0, -1.16 + 1.42 * two, 0.87 - 2 * two + 0.74 * hold);
    pot.scale.setScalar(1.06 - 0.31 * two + 0.095 * hold);
    mine.position.set(0, -3.75 - 0.59 * hold, 1.68 * two - 1.48 * hold);
    mine.rotation.y = 0.164 * sin(t * 1.47) * (1 - hold);
    brand.position.set(0, -7.32, 0.1);
    brand.scale.setScalar(hold);
    brand.visible = hold > 0;
    reveal(lt, t, 1.62, 0.023, 1);
    reveal(tot, t, 2.03, 0.094, 1);
    reveal(ls, t, 4.42, 0.023, -1);
    reveal(amt, t, 4.95, 0.096, -1);
    sparkles.forEach((a, i) => {
      let u = cl((t - 2.53 - i * 2.88) / 1.39);
      a.position.set((u - 0.5) * 7.6, i ? 0.93 : 0.76, 0.59);
      a.scale.setScalar(sin(u * pi));
    });
    sprays.forEach((f) => f(t));
    chips.forEach((f) => f(t));
    dust.position.y = -t * 0.55;
    dust.rotation.z = t * 0.12;
    r.render(sc, cam);
  }

  return { draw, canvas: r.domElement, renderer: r, scene: sc };
}
