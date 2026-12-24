import * as THREE from 'three';

export interface SceneTextures {
  concreteAlbedo: THREE.Texture;
  concreteRough: THREE.Texture;
  concreteNormal: THREE.Texture;
  belt: THREE.Texture;
  fenceMesh: THREE.Texture;
  hazard: THREE.Texture;
  grating: THREE.Texture;
  wallPanel: THREE.Texture;
  boxTissueBlue: THREE.Texture;
  boxTissueGold: THREE.Texture;
  boxKraft: THREE.Texture;
  /** 现场输送机台面：蓝色花纹钢板（1 m 见方可平铺） */
  convDeck: THREE.Texture;
  convDeckRough: THREE.Texture;
  convDeckNormal: THREE.Texture;
}

function load(loader: THREE.TextureLoader, url: string, opts: { srgb?: boolean; repeat?: [number, number]; aniso?: number } = {}): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = opts.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        if (opts.repeat) tex.repeat.set(opts.repeat[0], opts.repeat[1]);
        tex.anisotropy = opts.aniso ?? 8;
        tex.needsUpdate = true;
        resolve(tex);
      },
      undefined,
      (e) => reject(e),
    );
  });
}

export async function loadSceneTextures(maxAniso = 8): Promise<SceneTextures> {
  const loader = new THREE.TextureLoader();
  const base = '/textures';
  const [concreteAlbedo, concreteRough, concreteNormal, belt, fenceMesh, hazard, grating, wallPanel, boxTissueBlue, boxTissueGold, boxKraft, convDeck, convDeckRough, convDeckNormal] =
    await Promise.all([
      load(loader, `${base}/concrete_albedo.jpg`, { srgb: true, aniso: maxAniso }),
      load(loader, `${base}/concrete_rough.jpg`, { srgb: false, aniso: 4 }),
      load(loader, `${base}/concrete_normal.jpg`, { srgb: false, aniso: 4 }),
      load(loader, `${base}/belt_albedo.jpg`, { srgb: true, aniso: maxAniso }),
      load(loader, `${base}/fence_mesh.png`, { srgb: true, aniso: maxAniso }),
      load(loader, `${base}/hazard_stripes.jpg`, { srgb: true, aniso: 8 }),
      load(loader, `${base}/grating.png`, { srgb: true, aniso: 4 }),
      load(loader, `${base}/wall_panel.jpg`, { srgb: true, aniso: 8 }),
      load(loader, `${base}/box_tissue_blue.jpg`, { srgb: true, aniso: 8 }),
      load(loader, `${base}/box_tissue_gold.jpg`, { srgb: true, aniso: 8 }),
      load(loader, `${base}/box_kraft.jpg`, { srgb: true, aniso: 8 }),
      load(loader, `${base}/conv_deck.jpg`, { srgb: true, aniso: maxAniso }),
      load(loader, `${base}/conv_deck_rough.jpg`, { srgb: false, aniso: 4 }),
      load(loader, `${base}/conv_deck_normal.jpg`, { srgb: false, aniso: 4 }),
    ]);
  return {
    concreteAlbedo, concreteRough, concreteNormal, belt, fenceMesh, hazard, grating, wallPanel, boxTissueBlue, boxTissueGold, boxKraft,
    convDeck, convDeckRough, convDeckNormal,
  };
}

/** 生成中的贴图（仅用于静态平面，不参与 mipmap 过滤问题） */
export interface CanvasTextureOptions {
  width?: number;
  height?: number;
  font?: string;
  weight?: number | string;
  color?: string;
  bg?: string | null;
  letterSpacing?: number;
  paddingX?: number;
  align?: CanvasTextAlign;
  stroke?: string;
  sub?: string;
  subSize?: number;
  subColor?: string;
  subWeight?: number | string;
  subSpacing?: number;
  border?: string;
  borderWidth?: number;
  radius?: number;
  line?: string;
}

export function makeTextTexture(text: string, opts: CanvasTextureOptions = {}): THREE.CanvasTexture {
  const W = opts.width ?? 1024;
  const H = opts.height ?? 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  if (opts.bg) {
    ctx.fillStyle = opts.bg;
    if (opts.radius) {
      const r = opts.radius;
      ctx.beginPath();
      ctx.roundRect(0, 0, W, H, r);
      ctx.fill();
    } else {
      ctx.fillRect(0, 0, W, H);
    }
  }
  if (opts.border) {
    ctx.strokeStyle = opts.border;
    ctx.lineWidth = opts.borderWidth ?? 2;
    ctx.strokeRect(1, 1, W - 2, H - 2);
  }
  const fontFamily = opts.font ?? '"Noto Sans SC", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
  const weight = opts.weight ?? 700;
  const mainSize = opts.sub ? H * 0.52 : H * 0.64;
  ctx.textAlign = opts.align ?? 'center';
  ctx.textBaseline = 'middle';
  const x = opts.align === 'left' ? (opts.paddingX ?? 24) : W / 2;
  const y = opts.sub ? H * 0.39 : H * 0.52;
  ctx.font = `${weight} ${mainSize}px ${fontFamily}`;
  // manual letter-spacing to support all browsers
  if (opts.letterSpacing) {
    drawSpaced(ctx, text, x, y, opts.letterSpacing, opts.align ?? 'center');
  } else {
    ctx.fillStyle = opts.color ?? '#ffffff';
    ctx.fillText(text, x, y);
  }
  if (opts.sub) {
    const subSize = opts.subSize ?? H * 0.17;
    ctx.font = `${opts.subWeight ?? 600} ${subSize}px ${opts.font ?? fontFamily}`;
    ctx.fillStyle = opts.subColor ?? opts.color ?? '#ffffff';
    if (opts.subSpacing) drawSpaced(ctx, opts.sub, x, H * 0.77, opts.subSpacing, opts.align ?? 'center');
    else ctx.fillText(opts.sub, x, H * 0.77);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function drawSpaced(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, spacing: number, align: CanvasTextAlign) {
  const chars = Array.from(text);
  const widths = chars.map((c) => ctx.measureText(c).width + spacing);
  const total = widths.reduce((a, b) => a + b, 0) - spacing;
  let cx = align === 'center' ? x - total / 2 : x;
  ctx.textAlign = 'left';
  ctx.fillStyle = ctx.fillStyle ?? '#fff';
  chars.forEach((c, i) => {
    ctx.fillText(c, cx, y);
    cx += widths[i];
  });
  ctx.textAlign = align;
}

/** 地面漆字：透明背景 canvas，调用方需要设置 material.color */
export function makeStencilTexture(text: string, opts: { width?: number; height?: number; weight?: number; font?: string; spacing?: number } = {}): THREE.CanvasTexture {
  const W = opts.width ?? 1024;
  const H = opts.height ?? 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const size = H * 0.72;
  ctx.font = `${opts.weight ?? 800} ${size}px ${opts.font ?? '"Noto Sans SC", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif'}`;
  drawSpaced(ctx, text, W / 2, H * 0.53, opts.spacing ?? 10, 'center');
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export function makeSignTexture(main: string, sub?: string, opts: { width?: number; height?: number; bg?: string; fg?: string; accent?: string } = {}): THREE.CanvasTexture {
  const W = opts.width ?? 512;
  const H = opts.height ?? 384;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = opts.bg ?? '#0f1b2c';
  ctx.fillRect(0, 0, W, H);
  // frame
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 8, W - 16, H - 16);
  // top accent bar
  ctx.fillStyle = opts.accent ?? '#F2A33A';
  ctx.fillRect(8, 8, W - 16, 18);
  ctx.fillStyle = opts.fg ?? '#f4efe5';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${H * 0.46}px "Barlow Condensed", "Arial Narrow", sans-serif`;
  ctx.fillText(main, W / 2, H * 0.44);
  if (sub) {
    ctx.font = `600 ${H * 0.15}px "Manrope", "Noto Sans SC", sans-serif`;
    ctx.fillStyle = opts.accent ?? '#F2A33A';
    ctx.fillText(sub, W / 2, H * 0.78);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}
