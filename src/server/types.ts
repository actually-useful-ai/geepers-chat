/** Server-specific types for @geepers/chat */

export interface DetectedProvider {
  name: string;
  label: string;
  model: string;
  envKey: string;
}

export interface ServerConfig {
  port: number;
  host: string;
  mode: 'direct' | 'gateway';
  providers: DetectedProvider[];
  gatewayUrl: string;
  openBrowser: boolean;
}
