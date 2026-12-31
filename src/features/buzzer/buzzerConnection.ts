interface BuzzerConnectionOptions {
  onMessage: (event: MessageEvent<string>) => void;
  onConnectionChange?: (connected: boolean) => void;
}

export function connectBuzzerSocket({ onMessage, onConnectionChange }: BuzzerConnectionOptions): () => void {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const host = window.location.port === '4174' ? `${window.location.hostname}:3001` : window.location.host;
  let socket: WebSocket;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;

  const connect = () => {
    socket = new WebSocket(`${protocol}//${host}/ws/buzzer`);
    socket.onopen = () => { if (!cancelled) onConnectionChange?.(true); };
    socket.onmessage = (event) => { if (!cancelled) onMessage(event); };
    socket.onclose = () => {
      if (cancelled) return;
      onConnectionChange?.(false);
      timer = setTimeout(connect, 2000);
    };
  };
  connect();
  return () => {
    cancelled = true;
    clearTimeout(timer);
    socket.close();
  };
}
