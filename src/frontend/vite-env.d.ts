/// <reference types="vite/client" />

import type { DormitoryApi } from '@shared/types/ipc';

declare global {
  interface Window {
    dormitoryApi: DormitoryApi;
  }
}

export {};
