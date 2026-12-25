type Film<Surface> = {
  draw(t: number): void;
  canvas: Surface;
  renderer: import('three').WebGLRenderer;
  scene: import('three').Scene;
};
export function create(input: unknown, assets: unknown): Promise<Film<HTMLCanvasElement>>;
export function create(
  input: unknown,
  assets: unknown,
  surface: OffscreenCanvas
): Promise<Film<OffscreenCanvas>>;
