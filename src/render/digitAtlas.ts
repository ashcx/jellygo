import { CanvasSource, Container, Rectangle, Sprite, Texture } from 'pixi.js';

export interface DigitLabel {
  readonly container: Container;
  readonly sprites: Sprite[];
  text: string;
  tint: number;
}

const BLDG_CELL_W = 19;
const BLDG_CELL_H = 34;
const UNIT_CELL_W = 18;
const UNIT_CELL_H = 26;
const ATLAS_W = 192;
const ATLAS_H = 64;
const ATLAS_RES = 2;

export class DigitAtlas {
  public readonly source: CanvasSource;
  public readonly buildingGlyphs: Texture[] = [];
  public readonly buildingAdvances: number[] = [];
  public readonly unitGlyphs: Texture[] = [];
  public readonly unitAdvances: number[] = [];
  public readonly blankTex: Texture;

  private readonly canvas: HTMLCanvasElement;
  private fontsHooked = false;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = ATLAS_W * ATLAS_RES;
    this.canvas.height = ATLAS_H * ATLAS_RES;
    this.drawGlyphs();

    this.source = new CanvasSource({
      resource: this.canvas,
      resolution: ATLAS_RES,
      autoDensity: false,
    });
    this.source.autoGarbageCollect = false;

    for (let i = 0; i < 10; i++) {
      this.buildingGlyphs.push(
        new Texture({
          source: this.source,
          frame: new Rectangle(i * BLDG_CELL_W, 0, BLDG_CELL_W, BLDG_CELL_H),
        }),
      );
      this.unitGlyphs.push(
        new Texture({
          source: this.source,
          frame: new Rectangle(i * UNIT_CELL_W, BLDG_CELL_H, UNIT_CELL_W, UNIT_CELL_H),
        }),
      );
    }

    this.blankTex = new Texture({
      source: this.source,
      frame: new Rectangle(188, 60, 1, 1),
    });

    this.hookFontRefresh();
  }

  private drawGlyphs(): void {
    const ctx = this.canvas.getContext('2d')!;
    ctx.setTransform(ATLAS_RES, 0, 0, ATLAS_RES, 0, 0);
    ctx.clearRect(0, 0, ATLAS_W, ATLAS_H);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.font = '700 22px "JellyCalibriBold", Calibri, sans-serif';
    ctx.fillStyle = '#ffffff';
    this.buildingAdvances.length = 0;
    for (let i = 0; i < 10; i++) {
      const ch = String(i);
      const cx = i * BLDG_CELL_W + BLDG_CELL_W * 0.5;
      const cy = BLDG_CELL_H * 0.5;
      ctx.fillText(ch, cx, cy);
      this.buildingAdvances.push(Math.max(6, ctx.measureText(ch).width));
    }

    ctx.font = '700 13px "JellyCalibriBold", Calibri, sans-serif';
    ctx.strokeStyle = '#0b1220';
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.fillStyle = '#ffffff';
    this.unitAdvances.length = 0;
    for (let i = 0; i < 10; i++) {
      const ch = String(i);
      const cx = i * UNIT_CELL_W + UNIT_CELL_W * 0.5;
      const cy = BLDG_CELL_H + UNIT_CELL_H * 0.5;
      ctx.strokeText(ch, cx, cy);
      ctx.fillText(ch, cx, cy);
      this.unitAdvances.push(Math.max(5, ctx.measureText(ch).width));
    }
  }

  private hookFontRefresh(): void {
    if (this.fontsHooked || typeof document === 'undefined' || !document.fonts?.ready) return;
    this.fontsHooked = true;
    void document.fonts.ready.then(() => {
      this.drawGlyphs();
      this.source.update();
    });
  }
}

let sharedDigitAtlas: DigitAtlas | null = null;

export function getDigitAtlas(): DigitAtlas {
  if (!sharedDigitAtlas) {
    sharedDigitAtlas = new DigitAtlas();
  }
  return sharedDigitAtlas;
}

export function createDigitLabel(slotCount: number, blankTex: Texture): DigitLabel {
  const container = new Container();
  const sprites: Sprite[] = [];
  for (let i = 0; i < slotCount; i++) {
    const sp = new Sprite(blankTex);
    sp.anchor.set(0.5);
    sp.visible = false;
    container.addChild(sp);
    sprites.push(sp);
  }
  return { container, sprites, text: '', tint: 0xffffff };
}

export function updateDigitLabel(
  label: DigitLabel,
  text: string,
  glyphs: readonly Texture[],
  advances: readonly number[],
  blankTex: Texture,
  tint = 0xffffff,
): void {
  if (label.text === text && label.tint === tint) return;
  label.text = text;
  label.tint = tint;

  const slots = label.sprites.length;
  const count = Math.min(text.length, slots);
  let totalW = 0;
  for (let i = 0; i < count; i++) {
    const code = text.charCodeAt(i) - 48;
    totalW += code >= 0 && code <= 9 ? advances[code] : advances[0];
  }

  let cursor = -totalW * 0.5;
  for (let i = 0; i < slots; i++) {
    const sp = label.sprites[i];
    if (i < count) {
      const code = text.charCodeAt(i) - 48;
      const idx = code >= 0 && code <= 9 ? code : 0;
      const adv = advances[idx];
      sp.texture = glyphs[idx];
      sp.x = cursor + adv * 0.5;
      sp.tint = tint;
      sp.alpha = 1;
      sp.visible = true;
      cursor += adv;
    } else {
      if (sp.texture !== blankTex) sp.texture = blankTex;
      if (sp.visible) sp.visible = false;
    }
  }
}
