import type { ExportFormat, LogLevel, SignalStrength } from './types';

export function formatRuntime(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return `${String(hours).padStart(2, '0')}:${String(remainingMinutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function logLevelClass(level: LogLevel): string {
  if (level === 'ERROR') return 'badge-error';
  if (level === 'WARN') return 'badge-warning';
  if (level === 'DEBUG') return 'badge-info';
  return 'badge-success';
}

export function signalText(signal: SignalStrength): string {
  if (signal === 'strong') return '信号强';
  if (signal === 'medium') return '信号中';
  return '信号弱';
}

export function exportFormatLabel(format: ExportFormat): string {
  if (format === 'csv') return 'CSV';
  if (format === 'txt') return 'TXT';
  return '报告包';
}
