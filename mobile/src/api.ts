import {
  PRODUCTION_API_BASE,
  buildWsUrlFromHttp,
  createLiveTrackingClient,
} from '@livetracking/shared';

const envBase =
  typeof process !== 'undefined' && process.env?.EXPO_PUBLIC_API_URL
    ? process.env.EXPO_PUBLIC_API_URL.trim().replace(/\/+$/, '')
    : '';

export const API_HTTP_BASE = envBase || PRODUCTION_API_BASE;
export const API_WS_URL = buildWsUrlFromHttp(API_HTTP_BASE);

export const apiClient = createLiveTrackingClient(() => API_HTTP_BASE);
