/**
 * Drops the source maps vite-plugin-node-polyfills returns for packages, in builds that write
 * none (issue 2113).
 *
 * The plugin adds the Buffer, global and process shims with @rollup/plugin-inject, which returns
 * a source map with every changed module. Rollup keeps each one until the build ends, even with
 * `sourcemap: false`. Without those of the 1,188 package modules, the web build peaks 160 MB lower
 * (3,750 to 3,591 MB on 8ca916812), the background build 252 MB, and every output file is the same.
 *
 * Only packages (`node_modules`). For our own files Rollup uses the maps to name the right line
 * in a build error, and without them the line is off by the imports that plugins add on top.
 *
 * It wraps the plugin in `configResolved`, because the plugin sets up its transform (and its
 * filter) in its own `config` hook.
 */

const INJECT_PLUGIN = 'vite-plugin-node-polyfills:inject';

/** Plugins already wrapped: a config can be resolved more than once with the same plugins. */
const wrapped = new WeakSet();

const inPackage = id => /[\\/]node_modules[\\/]/.test(id);

export const dropPackageMaps = {
  name: 'drop-package-maps',
  apply: 'build',
  configResolved(config) {
    if (config.build.sourcemap) return;
    for (const plugin of config.plugins) {
      if (plugin.name !== INJECT_PLUGIN || typeof plugin.transform !== 'function' || wrapped.has(plugin)) continue;
      wrapped.add(plugin);
      const transform = plugin.transform;
      plugin.transform = Object.assign(async function (code, id, options) {
        const result = await transform.call(this, code, id, options);
        // null, not undefined: Rollup then records no map, and warns about none missing.
        return result?.map && inPackage(id) ? { ...result, map: null } : result;
      }, transform);
    }
  },
};
