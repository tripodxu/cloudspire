// The listener, H5 URLs and provider proxy must share the port even when the
// provider runtime is first imported after the listener has already bound.
let serverPort = 3456

export function setServerPort(port: number): void {
  serverPort = port
}

export function getServerPort(): number {
  return serverPort
}
