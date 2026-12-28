/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_STATIC_UI?: string;
  readonly VITE_DEMO_MODE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
