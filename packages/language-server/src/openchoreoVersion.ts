// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which OpenChoreo version the schemas and the CEL model follow. The base set
 * (schemas/ and celModel.generated.json) is the latest GA release; later
 * versions live in schemas/<major>.<minor>/ and celModel.<major>.<minor>.generated.json.
 */
export const BASE_VERSION = '1.3';
export const VERSIONS = ['1.3', '1.4'] as const;
export type SchemaVersion = (typeof VERSIONS)[number];

/** The newest known version at or below `version` ("1.4.0-m.3", "v1.3.2", "1.4"); the base one when unknown. */
export function schemaVersionOf(version: string | undefined): SchemaVersion {
  const m = /^v?(\d+)\.(\d+)/.exec(version ?? '');
  if (!m) return BASE_VERSION;
  const value = (v: string) => v.split('.').map(Number).reduce((a, n) => a * 1000 + n);
  const wanted = Number(m[1]) * 1000 + Number(m[2]);
  return [...VERSIONS].reverse().find((v) => value(v) <= wanted) ?? BASE_VERSION;
}
