import React, { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, Globe, History, Lock, ShieldCheck, Bot } from 'lucide-react'

interface InfoPageLayoutProps {
  title: string
  metaTitle: string
  subtitle: string
  icon: React.ReactNode
  children: React.ReactNode
}

const InfoPageLayout: React.FC<InfoPageLayoutProps> = ({
  title,
  metaTitle,
  subtitle,
  icon,
  children,
}) => {
  useEffect(() => {
    document.title = metaTitle
  }, [metaTitle])

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans">
      <header className="border-b border-slate-800 bg-slate-900/70 backdrop-blur">
        <div className="max-w-4xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm font-semibold text-teal-400 hover:text-teal-300 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Explorer</span>
          </Link>
          <nav aria-label="Site documentation" className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
            <Link to="/history" className="hover:text-teal-400 transition-colors">
              History
            </Link>
            <Link to="/privacy" className="hover:text-teal-400 transition-colors">
              Privacy Policy
            </Link>
            <Link to="/security" className="hover:text-teal-400 transition-colors">
              Security Policy
            </Link>
            <a href="/llms.txt" className="hover:text-teal-400 transition-colors inline-flex items-center gap-1">
              <Bot className="w-3.5 h-3.5" />
              <span>llms.txt</span>
            </a>
          </nav>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 py-8 flex flex-col gap-6">
        <div className="flex items-start gap-3 border-b border-slate-800 pb-5">
          <div className="p-2.5 rounded-xl bg-teal-500/10 border border-teal-500/30 text-teal-400 shrink-0">
            {icon}
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">{title}</h1>
            <p className="text-sm text-slate-400 mt-1">{subtitle}</p>
          </div>
        </div>

        <div className="flex flex-col gap-5 text-sm leading-relaxed text-slate-300">{children}</div>

        <footer className="border-t border-slate-800 pt-5 mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
          <span>
            Global Soil Explorer (<code>gsoil.vercel.app</code>) — MIT License
          </span>
          <div className="flex items-center gap-4">
            <a
              href="https://github.com/IRushee/global-soil-explorer"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-teal-400 transition-colors inline-flex items-center gap-1"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>GitHub Repository</span>
            </a>
            <a href="/sitemap.xml" className="hover:text-teal-400 transition-colors">
              Sitemap
            </a>
          </div>
        </footer>
      </main>
    </div>
  )
}

export const HistoryPage: React.FC = () => (
  <InfoPageLayout
    title="Project & Dataset History"
    metaTitle="History — Global Soil Explorer (HWSD v2.0)"
    subtitle="Release milestones, scientific dataset lineage, and platform architecture evolution."
    icon={<History className="w-6 h-6" />}
  >
    <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/50 flex flex-col gap-2">
      <h2 className="text-base font-semibold text-white">Scientific Dataset Lineage</h2>
      <p>
        Global Soil Explorer serves spatial and tabular observations derived directly from the{' '}
        <strong>FAO / IIASA Harmonized World Soil Database v2.0 (HWSD v2.0)</strong> at 30
        arc-second (~1 km) resolution across seven standard depth horizons (D1: 0–20 cm through
        D7: 150–200 cm), using WRB 2022 taxonomy and USDA soil texture classes.
      </p>
      <p>
        Missing, ocean, glacier, or bedrock cells remain marked as non-soil/no-data rather than
        being synthetically interpolated, preserving scientific fidelity.
      </p>
    </section>

    <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/50 flex flex-col gap-3">
      <h2 className="text-base font-semibold text-white">Platform Milestones</h2>
      <ul className="list-disc pl-5 flex flex-col gap-2">
        <li>
          <strong>Foundation &amp; Data Pipeline</strong>: Indexed HWSD v2.0 SQLite/spatial grid and
          FastAPI query engine for vertical profile retrieval and vector tiles.
        </li>
        <li>
          <strong>Edge Acceleration &amp; Performance</strong>: Added Cloudflare Worker API/tile edge
          caching, quantized click caching, and fast zoom z0–z3 grid aggregation.
        </li>
        <li>
          <strong>Scientific Calibration Pass</strong>: Expanded to 23 HWSD layers (physical,
          chemical, hydrologic, WRB/Köppen, dominance share, and non-soil mask), weighted zonal
          statistics, and 3×3 modal stencil aggregation across overview zooms.
        </li>
        <li>
          <strong>3D Globe &amp; Search Optimization</strong>: Added 3D Globe / EPSG:3857 Mercator
          projection toggle, 0 ms local coordinate/place search with Photon + Nominatim fallback,
          and concise canonical hosting at <code>gsoil.vercel.app</code>.
        </li>
      </ul>
    </section>
  </InfoPageLayout>
)

export const PrivacyPage: React.FC = () => (
  <InfoPageLayout
    title="Privacy Policy"
    metaTitle="Privacy Policy — Global Soil Explorer"
    subtitle="Zero tracking cookies, local browser storage, and transparent third-party tile/geocoding requests."
    icon={<Lock className="w-6 h-6" />}
  >
    <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/50 flex flex-col gap-2">
      <h2 className="text-base font-semibold text-white">No Accounts, Cookies, or Analytics</h2>
      <p>
        Global Soil Explorer does not require sign-in, does not set tracking or advertising cookies,
        and does not collect personal profiles or sell user data.
      </p>
    </section>

    <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/50 flex flex-col gap-2">
      <h2 className="text-base font-semibold text-white">Data Stored Locally in Your Browser</h2>
      <p>
        Preferences and convenience state are stored exclusively in your browser{' '}
        <code>localStorage</code> and never uploaded automatically:
      </p>
      <ul className="list-disc pl-5 flex flex-col gap-1 text-slate-300">
        <li>Theme, sidebar/panel widths, map projection, coordinate format, and depth unit preferences</li>
        <li>Pinned site bookmarks, saved map views, and recent place search history</li>
        <li>Active study area, basemap, and dataset selection</li>
      </ul>
      <p className="text-slate-400">
        You can erase all locally stored data at any time by clearing site storage in your browser.
      </p>
    </section>

    <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/50 flex flex-col gap-2">
      <h2 className="text-base font-semibold text-white">External Service Requests</h2>
      <p>
        When you inspect locations, search place names, or pan the map, your browser sends standard
        HTTPS requests (including IP address and requested coordinates/queries) to:
      </p>
      <ul className="list-disc pl-5 flex flex-col gap-1">
        <li>
          <strong>Cloudflare Worker &amp; Soil API</strong> (
          <code>global-soil-explorer.irushee.workers.dev</code>) for HWSD v2.0 observations and MVT
          vector tiles
        </li>
        <li>
          <strong>Komoot Photon &amp; OpenStreetMap Nominatim</strong> (<code>photon.komoot.io</code>,{' '}
          <code>nominatim.openstreetmap.org</code>) for optional place-name geocoding
        </li>
        <li>
          <strong>Esri World Imagery / Shaded Relief &amp; OpenStreetMap</strong> for basemap imagery
          tiles
        </li>
      </ul>
    </section>
  </InfoPageLayout>
)

export const SecurityPage: React.FC = () => (
  <InfoPageLayout
    title="Security Policy"
    metaTitle="Security Policy — Global Soil Explorer"
    subtitle="Vulnerability disclosure process, security headers, and read-only service scope."
    icon={<ShieldCheck className="w-6 h-6" />}
  >
    <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/50 flex flex-col gap-2">
      <h2 className="text-base font-semibold text-white">Reporting Vulnerabilities</h2>
      <p>
        If you discover a security vulnerability in <code>gsoil.vercel.app</code> or its backend
        services, please report it privately rather than opening a public issue:
      </p>
      <ul className="list-disc pl-5 flex flex-col gap-1">
        <li>
          GitHub Security Advisories:{' '}
          <a
            href="https://github.com/IRushee/global-soil-explorer/security/advisories/new"
            target="_blank"
            rel="noopener noreferrer"
            className="text-teal-400 underline hover:text-teal-300"
          >
            Submit Private Advisory
          </a>
        </li>
        <li>
          RFC 9116 Contact File:{' '}
          <a href="/.well-known/security.txt" className="text-teal-400 underline hover:text-teal-300">
            /.well-known/security.txt
          </a>
        </li>
      </ul>
    </section>

    <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/50 flex flex-col gap-2">
      <h2 className="text-base font-semibold text-white">Security Posture &amp; Scope</h2>
      <ul className="list-disc pl-5 flex flex-col gap-1">
        <li>Strict HTTPS transport (HSTS preload), <code>X-Content-Type-Options: nosniff</code>, and <code>SAMEORIGIN</code> framing policy</li>
        <li>Read-only public FAO HWSD v2.0 spatial queries with no server-side session state or PII database</li>
        <li>Open-source MIT codebase auditable on GitHub</li>
      </ul>
    </section>
  </InfoPageLayout>
)
