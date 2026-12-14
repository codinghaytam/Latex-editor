interface Props {
  log: string;
}

export function LogPanel({ log }: Props) {
  if (!log) {
    return <div className="log-empty">Compile output will appear here.</div>;
  }
  return <pre className="log-output">{log}</pre>;
}
