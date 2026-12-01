import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire, Module } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const componentPath = fileURLToPath(new URL('../src/components/ui/Alert.jsx', import.meta.url));
const source = fs.readFileSync(componentPath, 'utf8');
const compiled = require('esbuild').transformSync(source, { loader: 'jsx', format: 'cjs' }).code;
const componentModule = new Module(componentPath);
componentModule.filename = componentPath;
componentModule.paths = Module._nodeModulePaths(path.dirname(componentPath));
componentModule._compile(compiled, componentPath);
const Alert = componentModule.exports.default;

test('ordinary feedback remains a polite status', () => {
    assert.match(renderToStaticMarkup(React.createElement(Alert, {}, 'Message')), /role="status"/);
});

test('errors remain assertive alerts', () => {
    assert.match(renderToStaticMarkup(React.createElement(Alert, { tone: 'error' }, 'Message')), /role="alert"/);
});

test('warnings remain polite unless urgency is explicitly requested', () => {
    assert.match(renderToStaticMarkup(React.createElement(Alert, { tone: 'warning' }, 'Message')), /role="status"/);
});

test('changed workshop instructions can preserve their assertive announcement', () => {
    const html = renderToStaticMarkup(React.createElement(Alert, {
        tone: 'warning',
        announcement: 'assertive',
    }, 'Consignes modifiées'));
    assert.match(html, /role="alert"/);
    assert.match(html, /Consignes modifiées/);
});

test('a container can leave the announcement to its existing child', () => {
    const html = renderToStaticMarkup(React.createElement(Alert, { announcement: false }, 'Message'));
    assert.doesNotMatch(html, /role=/);
});
