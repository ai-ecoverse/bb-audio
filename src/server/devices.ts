import type { Device } from "../shared/devices.ts";

/** Which of the things that wait are meant: those for the device of this talk, or only the others. */
export interface Scope {
  /** Null when the app or page did not say; then everything is for here. */
  device: Device | null;
  elsewhere: boolean;
}

/** The one rule for what belongs on a device. An empty list, or none, means that it can be done anywhere. */
export const isIn =
  ({ device, elsewhere }: Scope) =>
  ({ devices = [] }: { devices?: readonly string[] | undefined }): boolean =>
    (device === null || devices.length === 0 || devices.includes(device)) !== elsewhere;

/** Ends a sentence such as "Nothing waits for the user". */
export const placeOf = ({ device, elsewhere }: Scope): string =>
  device === null ? "" : elsewhere ? " on other devices" : " on this device";

const NAMES: Record<Device, string> = {
  iphone: "iPhone",
  ipad: "iPad",
  mac: "Mac",
  vision: "Apple Vision Pro",
  watch: "Apple Watch",
  car: "car",
};
const isKnown = (device: string): device is Device => Object.hasOwn(NAMES, device);

export const nameOfDevice = (device: string): string => (isKnown(device) ? NAMES[device] : device);
