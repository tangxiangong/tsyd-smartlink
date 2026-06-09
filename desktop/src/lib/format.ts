import type { LogLevel } from './types';

export function formatRuntime(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function logLevelClass(level: LogLevel): string {
  if (level === 'ERROR') return 'badge-error';
  if (level === 'WARN') return 'badge-warning';
  if (level === 'DEBUG') return 'badge-info';
  return 'badge-success';
}

export function signalText(signal: 'strong' | 'medium' | 'weak'): string {
  if (signal === 'strong') return '信号强';
  if (signal === 'medium') return '信号中';
  return '信号弱';
}

export function exportFormatLabel(format: 'csv' | 'txt' | 'bundle'): string {
  if (format === 'csv') return 'CSV';
  if (format === 'txt') return 'TXT';
  return '报告包';
}
