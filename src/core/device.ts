/** Processor cores. iPhones have six and do not tell. */
export const cores = /iPhone|iPad/.test(navigator.userAgent) ? 6 : navigator.hardwareConcurrency ?? 4;
