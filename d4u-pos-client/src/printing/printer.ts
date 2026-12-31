/**
 * Thermal printer transports. "browser" prints the on-screen layout through the
 * operating system's driver; "usb" and "serial" send ESC/POS bytes straight to
 * the printer (Chrome/Edge over https or localhost only). Bluetooth printers
 * paired as a COM port work through "serial".
 */
export type PrinterMode = 'browser' | 'usb' | 'serial';

export interface PrinterSettings {
  mode: PrinterMode;
  baudRate?: number;
}

export function directPrintSupported(mode: PrinterMode): boolean {
  if (mode === 'browser') return true;
  const nav = navigator as any;
  return mode === 'usb' ? !!nav.usb : !!nav.serial;
}

/** Asks the user to pick the printer. Must run from a click. */
export async function connectPrinter(mode: PrinterMode): Promise<string> {
  if (!directPrintSupported(mode)) throw new Error('This browser cannot talk to printers directly. Use Chrome or Edge.');
  const nav = navigator as any;
  if (mode === 'usb') {
    const device = await nav.usb.requestDevice({ filters: [] });
    return device.productName || 'USB printer';
  }
  if (mode === 'serial') {
    await nav.serial.requestPort();
    return 'Serial / Bluetooth printer';
  }
  return 'System printer';
}

async function sendUsb(bytes: Uint8Array) {
  const device = (await (navigator as any).usb.getDevices())[0];
  if (!device) throw new Error('No USB printer connected yet. Press "Connect printer" in POS Settings.');
  await device.open();
  try {
    if (!device.configuration) await device.selectConfiguration(1);
    for (const iface of device.configuration.interfaces) {
      const endpoint = iface.alternate.endpoints.find((e: any) => e.direction === 'out' && e.type === 'bulk');
      if (!endpoint) continue;
      await device.claimInterface(iface.interfaceNumber);
      const result = await device.transferOut(endpoint.endpointNumber, bytes);
      if (result.status !== 'ok') throw new Error(`Printer refused the data (${result.status}).`);
      return;
    }
    throw new Error('That USB device is not a printer.');
  } finally {
    await device.close();
  }
}

async function sendSerial(bytes: Uint8Array, baudRate: number) {
  const port = (await (navigator as any).serial.getPorts())[0];
  if (!port) throw new Error('No serial printer connected yet. Press "Connect printer" in POS Settings.');
  await port.open({ baudRate });
  try {
    const writer = port.writable.getWriter();
    try {
      await writer.write(bytes);
    } finally {
      writer.releaseLock();
    }
  } finally {
    await port.close();
  }
}

// One job at a time: a second job must not open the device mid-write.
let queue: Promise<unknown> = Promise.resolve();

export function sendToPrinter(bytes: Uint8Array, settings: PrinterSettings): Promise<void> {
  const job = queue.then(() => (settings.mode === 'usb' ? sendUsb(bytes) : sendSerial(bytes, settings.baudRate || 9600)));
  queue = job.catch(() => undefined);
  return job;
}
