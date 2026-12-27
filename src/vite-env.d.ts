/// <reference types="vite/client" />

// Stylesheets are imported for their side effect only; this keeps the
// TypeScript 7 side-effect import check happy for every asset Vite handles.
declare module "*.css";
