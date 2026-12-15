import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GOV_DATASET_CATALOG } from './src/mcp/catalog';
import {
  fetchBhuvanWmsCapabilities,
  fetchDemElevationGrid,
  fetchLiveSpatialGrid,
  geocodeMaharashtra,
  probeAllProviders,
  warnIfNominatimUserAgentMissing,
} from './src/mcp/clients';
import { buildAreaProfile } from './src/mcp/layers';
import { inspectGeoJsonPayload } from './src/mcp/mapBuilder';
import { executeMcpTool, handleMcpJsonRpc, MCP_TOOLS } from './src/mcp/registry';
import {
  createOriginHostGuard,
  parseLatitude,
  parseLongitude,
  parsePositiveNumber,
} from './src/mcp/security';
import { generateStandaloneMapHtml } from './src/mcp/standaloneMapHtml';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getCliArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && idx + 1 < process.argv.length ? process.argv[idx + 1] : undefined;
}

const PORT = Number(getCliArg('--port') ?? process.env.PORT) || 3000;
const HOST = process.env.HOST?.trim() || getCliArg('--host')?.trim() || '127.0.0.1';
const IS_PROD = process.env.NODE_ENV === 'production' || process.argv.includes('--prod');

async function startServer() {
  warnIfNominatimUserAgentMissing();

  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const originHostGuard = createOriginHostGuard();
  app.use('/mcp', originHostGuard);
  app.use('/api', originHostGuard);
  app.options('/mcp', originHostGuard);

  // Standard MCP JSON-RPC 2.0 Streamable HTTP endpoint
  app.post('/mcp', async (req, res) => {
    try {
      const response = await handleMcpJsonRpc(req.body ?? {});
      if (response === null) {
        res.status(202).end();
        return;
      }
      res.json(response);
    } catch (err) {
      res.status(500).json({
        jsonrpc: '2.0',
        id: req.body?.id ?? null,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : 'Internal MCP error',
        },
      });
    }
  });

  // REST convenience endpoints backing the interactive Cartographic Daylight UI
  app.get('/api/mcp/tools', (_req, res) => {
    res.json({
      server: 'maharashtra-geo-mcp',
      version: '0.1.0',
      endpoint: '/mcp',
      tools: MCP_TOOLS,
    });
  });

  app.post('/api/mcp/call', async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name : '';
    const args =
      req.body?.arguments && typeof req.body.arguments === 'object' ? req.body.arguments : {};
    if (!name) {
      res.status(400).json({ error: 'Tool name is required' });
      return;
    }
    try {
      const result = await executeMcpTool(name, args);
      res.json({ tool: name, result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Tool execution failed',
      });
    }
  });

  app.get('/api/profile', async (req, res) => {
    const q = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : 'Waksai, Maharashtra';
    let radiusKm = 2;
    if (req.query.radius_km !== undefined) {
      const parsedRadius = parsePositiveNumber(req.query.radius_km);
      if (parsedRadius === null) {
        res.status(400).json({ error: 'radius_km must be a positive finite number' });
        return;
      }
      radiusKm = parsedRadius;
    }
    const detail = req.query.detail === 'true';
    try {
      const profile = await buildAreaProfile(q, radiusKm, detail);
      res.json(profile);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to build profile' });
    }
  });

  app.get('/api/terrain-grid', async (req, res) => {
    const hasAnyBoundParam =
      req.query.south !== undefined ||
      req.query.west !== undefined ||
      req.query.north !== undefined ||
      req.query.east !== undefined;

    let explicitBounds: { south: number; west: number; north: number; east: number } | null = null;
    if (hasAnyBoundParam) {
      const south = parseLatitude(req.query.south);
      const west = parseLongitude(req.query.west);
      const north = parseLatitude(req.query.north);
      const east = parseLongitude(req.query.east);
      if (
        south === null ||
        west === null ||
        north === null ||
        east === null ||
        north <= south + 0.0005 ||
        east <= west + 0.0005
      ) {
        res.status(400).json({
          error: 'Valid south/north ([-90,90]) and west/east ([-180,180]) bounding coordinates with north > south and east > west are required',
        });
        return;
      }
      explicitBounds = { south, west, north, east };
    }

    const hasLatParam = req.query.lat !== undefined;
    const hasLonParam = req.query.lon !== undefined;
    let lat: number | null = null;
    let lon: number | null = null;

    if (hasLatParam || hasLonParam) {
      lat = parseLatitude(req.query.lat);
      lon = parseLongitude(req.query.lon);
      if (lat === null || lon === null) {
        res.status(400).json({ error: 'Valid numeric lat ([-90,90]) and lon ([-180,180]) parameters are required' });
        return;
      }
    } else if (explicitBounds) {
      lat = (explicitBounds.south + explicitBounds.north) * 0.5;
      lon = (explicitBounds.west + explicitBounds.east) * 0.5;
    }

    if (lat === null || lon === null) {
      res.status(400).json({ error: 'Valid numeric lat/lon or south/west/north/east parameters are required' });
      return;
    }

    let radiusKm = 4;
    if (req.query.radius_km !== undefined) {
      const parsedRadius = parsePositiveNumber(req.query.radius_km);
      if (parsedRadius === null) {
        res.status(400).json({ error: 'radius_km must be a positive finite number' });
        return;
      }
      radiusKm = parsedRadius;
    }

    let gridSize = 96;
    if (req.query.grid_size !== undefined) {
      const parsedSize = parsePositiveNumber(req.query.grid_size);
      if (parsedSize === null) {
        res.status(400).json({ error: 'grid_size must be a positive finite number (16–192)' });
        return;
      }
      gridSize = Math.max(16, Math.min(192, Math.round(parsedSize)));
    }

    const name =
      typeof req.query.name === 'string' && req.query.name.trim()
        ? req.query.name.trim()
        : `Area (${lat.toFixed(4)}, ${lon.toFixed(4)})`;
    const district =
      typeof req.query.district === 'string' && req.query.district.trim()
        ? req.query.district.trim()
        : 'Maharashtra';

    try {
      const grid = await fetchDemElevationGrid(
        lat,
        lon,
        radiusKm,
        name,
        district,
        gridSize,
        explicitBounds
      );
      res.json(grid);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Upstream Terrarium DEM tiles unavailable',
      });
    }
  });

  app.get('/api/spatial-grid', async (req, res) => {
    const rawLayer = typeof req.query.layer === 'string' ? req.query.layer.trim() : '';
    if (!['aqi', 'wind', 'rainfall', 'soil'].includes(rawLayer)) {
      res.status(400).json({ error: 'layer must be one of aqi, wind, rainfall, soil' });
      return;
    }
    const south = parseLatitude(req.query.south);
    const west = parseLongitude(req.query.west);
    const north = parseLatitude(req.query.north);
    const east = parseLongitude(req.query.east);
    if (
      south === null ||
      west === null ||
      north === null ||
      east === null ||
      north <= south ||
      east <= west
    ) {
      res.status(400).json({
        error: 'Valid south/north ([-90,90]) and west/east ([-180,180]) bounding coordinates with north > south and east > west are required',
      });
      return;
    }
    try {
      const grid = await fetchLiveSpatialGrid(
        rawLayer as 'aqi' | 'wind' | 'rainfall' | 'soil',
        { south, west, north, east },
        4
      );
      res.json(grid);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Upstream live spatial grid unavailable',
      });
    }
  });

  app.get('/api/geocode', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!q) {
      res.status(400).json({ error: 'Query parameter q is required' });
      return;
    }
    try {
      const result = await geocodeMaharashtra(q, 2);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Geocoding failed' });
    }
  });

  app.get('/api/catalog', (_req, res) => {
    res.json({
      total: GOV_DATASET_CATALOG.length,
      datasets: GOV_DATASET_CATALOG,
    });
  });

  app.get('/api/probe', async (_req, res) => {
    try {
      const providers = await probeAllProviders();
      res.json({ probed_at: new Date().toISOString(), providers });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Probe failed' });
    }
  });

  app.get('/api/wms/capabilities', async (_req, res) => {
    try {
      const caps = await fetchBhuvanWmsCapabilities();
      res.json(caps);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to probe WMS capabilities',
      });
    }
  });

  app.post('/api/geojson/inspect', (req, res) => {
    try {
      const out = inspectGeoJsonPayload(req.body?.geojson ?? req.body);
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid GeoJSON payload' });
    }
  });

  app.post('/api/map/html', async (req, res) => {
    try {
      let radiusKm = 2;
      if (!req.body?.profile && req.body?.radius_km !== undefined) {
        const parsedRadius = parsePositiveNumber(req.body.radius_km);
        if (parsedRadius === null) {
          res.status(400).json({ error: 'radius_km must be a positive finite number' });
          return;
        }
        radiusKm = parsedRadius;
      }
      const profile = req.body?.profile
        ? req.body.profile
        : await buildAreaProfile(
            typeof req.body?.place_or_coords === 'string' ? req.body.place_or_coords : 'Waksai, Maharashtra',
            radiusKm,
            false
          );
      const html = generateStandaloneMapHtml(profile);
      const safeSlug = String(profile.place?.district || 'maharashtra')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}_geo_mcp_map.html"`);
      res.send(html);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Map generation failed' });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distFromBundle = path.resolve(__dirname, '..', 'dist');
    const distDir = fs.existsSync(path.join(distFromBundle, 'index.html'))
      ? distFromBundle
      : path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    process.stderr.write(
      `Maharashtra Geo-Intelligence MCP listening on http://${HOST}:${PORT} (${IS_PROD ? 'production' : 'development'})\n`
    );
  });
}

startServer().catch((err) => {
  process.stderr.write(`Failed to start server: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
