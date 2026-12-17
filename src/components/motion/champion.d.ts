export function create(
  input: unknown,
  assets: unknown
): Promise<{
  draw(t: number): void;
  canvas: HTMLCanvasElement;
  renderer: import('three').WebGLRenderer;
  scene: import('three').Scene;
}>;
