export const TIMING_CLIENTS = ['web', 'android', 'ios', 'mac'] as const;
export const TIMING_METRICS = [
  'launch_first_frame',
  'launch_first_card',
  'launch_fresh_card',
  'start_tap_next_screen',
  'onboarding_first_card',
  'tab_switch',
  'map_first_frame',
  'map_first_bus',
  'profile_save',
  'request_total',
] as const;
export const TIMING_STARTS = ['cold', 'warm'] as const;
export const TIMING_CONNECTIONS = ['wifi', 'cellular', 'unknown'] as const;
export const TIMING_PROTOCOLS = ['http1', 'http2', 'http3', 'unknown'] as const;
export const MAX_TIMING_SAMPLES = 20;
export const MAX_TIMING_MS = 120_000;
