// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * The keywords of the openAPIV3 schemas that ComponentTypes, Traits,
 * ResourceTypes, ProjectTypes and Workflows declare for their parameters and
 * environment configs, including the OpenChoreo extensions the portal and
 * auto-build read.
 */
import type { Schema } from './schemaWalk';

const ref = { $ref: '#/$defs/schema' };
const flag = (description: string): Schema => ({ type: 'boolean', description });

const SCHEMA: Schema = {
  type: 'object',
  description: 'A JSON Schema (openAPIV3) node.',
  properties: {
    type: { type: 'string', enum: ['object', 'string', 'integer', 'number', 'boolean', 'array'], description: 'The type of the value.' },
    title: { type: 'string', description: 'A short title shown in forms.' },
    description: { type: 'string', description: 'Shown as help text in forms and hovers.' },
    default: { description: 'The value used when none is given.' },
    enum: { type: 'array', items: {}, description: 'The allowed values.' },
    properties: { type: 'object', additionalProperties: ref, description: 'The fields of an object, by name.' },
    required: { type: 'array', items: { type: 'string' }, description: 'Fields that must be set.' },
    additionalProperties: { description: 'The schema of map values (or false to forbid other fields).', ...ref },
    items: { description: 'The schema of the elements of an array.', ...ref },
    format: { type: 'string', enum: ['date-time', 'date', 'duration', 'email', 'hostname', 'ipv4', 'ipv6', 'uri', 'uuid', 'byte', 'int32', 'int64', 'float', 'double', 'password'], description: 'A format hint for strings and numbers.' },
    pattern: { type: 'string', description: 'A regular expression strings must match.' },
    minLength: { type: 'integer', description: 'Minimum string length.' },
    maxLength: { type: 'integer', description: 'Maximum string length.' },
    minimum: { type: 'number', description: 'Minimum value.' },
    maximum: { type: 'number', description: 'Maximum value.' },
    exclusiveMinimum: { type: 'boolean', description: 'Exclude the minimum itself.' },
    exclusiveMaximum: { type: 'boolean', description: 'Exclude the maximum itself.' },
    multipleOf: { type: 'number', description: 'Values must be a multiple of this.' },
    minItems: { type: 'integer', description: 'Minimum number of elements.' },
    maxItems: { type: 'integer', description: 'Maximum number of elements.' },
    uniqueItems: flag('Elements must be unique.'),
    minProperties: { type: 'integer', description: 'Minimum number of fields.' },
    maxProperties: { type: 'integer', description: 'Maximum number of fields.' },
    nullable: flag('The value may be null.'),
    oneOf: { type: 'array', items: ref, description: 'Exactly one of these schemas must match.' },
    anyOf: { type: 'array', items: ref, description: 'At least one of these schemas must match.' },
    allOf: { type: 'array', items: ref, description: 'All of these schemas must match.' },
    $ref: { type: 'string', description: 'A reference to a schema in $defs, e.g. "#/$defs/Resources".' },
    $defs: { type: 'object', additionalProperties: ref, description: 'Reusable schemas, referenced as "#/$defs/<name>".' },
    'x-kubernetes-preserve-unknown-fields': flag('Keep fields the schema does not declare.'),
    'x-kubernetes-int-or-string': flag('Accept an integer or a string.'),
    'x-openchoreo-component-parameter-repository-url': flag('This parameter holds the source repository URL (linked components, auto-build, the portal).'),
    'x-openchoreo-component-parameter-repository-branch': flag('This parameter holds the branch to build.'),
    'x-openchoreo-component-parameter-repository-commit': flag('This parameter holds the commit to build.'),
    'x-openchoreo-component-parameter-repository-app-path': flag('This parameter holds the path of the app in the repository.'),
    'x-openchoreo-component-parameter-repository-secret-ref': flag('This parameter names the SecretReference with the repository credentials.'),
  },
};

export const JSON_SCHEMA_META: Schema = { ...SCHEMA, $defs: { schema: SCHEMA } };
