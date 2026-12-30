export interface OrbSubject {
  above: number[];
  below: number[];
  picture: HTMLCanvasElement | null;
}

export function orbSubject(hue: number, pictures?: (HTMLImageElement | ImageBitmap | HTMLCanvasElement)[]): OrbSubject;
