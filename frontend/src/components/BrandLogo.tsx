import React, { useId } from 'react'

interface BrandLogoProps {
  className?: string
  title?: string
}

/** Architectural stratified-earth & orbital meridian SVG mark for Global Soil Explorer. */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  className = 'w-6 h-6',
  title = 'Global Soil Explorer',
}) => {
  const uid = useId().replace(/:/g, '')
  const bgId = `gse-bg-${uid}`
  const rimId = `gse-rim-${uid}`
  const oceanId = `gse-ocean-${uid}`
  const s1Id = `gse-s1-${uid}`
  const s2Id = `gse-s2-${uid}`
  const s3Id = `gse-s3-${uid}`
  const orbitId = `gse-orb-${uid}`
  const clipId = `gse-globe-${uid}`

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      role="img"
      aria-label={title}
    >
      <defs>
        <radialGradient id={bgId} cx="30%" cy="22%" r="85%">
          <stop offset="0%" stopColor="#132238" />
          <stop offset="60%" stopColor="#09111e" />
          <stop offset="100%" stopColor="#050911" />
        </radialGradient>
        <linearGradient id={rimId} x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.28" />
          <stop offset="50%" stopColor="#2dd4bf" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0.06" />
        </linearGradient>
        <radialGradient id={oceanId} cx="34%" cy="28%" r="72%">
          <stop offset="0%" stopColor="#5eead4" />
          <stop offset="42%" stopColor="#0d9488" />
          <stop offset="100%" stopColor="#042f2e" />
        </radialGradient>
        <linearGradient id={s1Id} x1="14" y1="31" x2="52" y2="41" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fbbf24" />
          <stop offset="55%" stopColor="#d97706" />
          <stop offset="100%" stopColor="#b45309" />
        </linearGradient>
        <linearGradient id={s2Id} x1="14" y1="39" x2="52" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#c2591b" />
          <stop offset="55%" stopColor="#9a3412" />
          <stop offset="100%" stopColor="#7c2d12" />
        </linearGradient>
        <linearGradient id={s3Id} x1="16" y1="45" x2="48" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#6b2b12" />
          <stop offset="100%" stopColor="#2e1309" />
        </linearGradient>
        <linearGradient id={orbitId} x1="10" y1="44" x2="54" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2dd4bf" stopOpacity="0.15" />
          <stop offset="50%" stopColor="#99f6e4" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#fbbf24" stopOpacity="0.7" />
        </linearGradient>
        <clipPath id={clipId}>
          <circle cx="32" cy="32" r="20.5" />
        </clipPath>
      </defs>

      <rect x="2" y="2" width="60" height="60" rx="16" fill={`url(#${bgId})`} />
      <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="15.25" stroke={`url(#${rimId})`} strokeWidth="1.5" />
      <path d="M10.5 39.5 C8.5 28.5 19.5 16.5 34.5 13 C44.5 10.6 52.5 14 54.5 21" stroke="#2dd4bf" strokeOpacity="0.22" strokeWidth="1.4" strokeLinecap="round" />

      <g clipPath={`url(#${clipId})`}>
        <circle cx="32" cy="32" r="20.5" fill={`url(#${oceanId})`} />
        <path d="M12 25.5 C21 29.2 43 29.2 52 25.5" stroke="#ccfbf1" strokeOpacity="0.34" strokeWidth="1.2" fill="none" />
        <ellipse cx="29" cy="32" rx="9.5" ry="20.5" stroke="#ccfbf1" strokeOpacity="0.3" strokeWidth="1.2" fill="none" />

        <path d="M10 35.5 C21 29.5 41 37.5 54 28.5 L54 55 L10 55 Z" fill={`url(#${s1Id})`} />
        <path d="M10 41.5 C22 36.2 40 43.2 54 35.2 L54 55 L10 55 Z" fill={`url(#${s2Id})`} />
        <path d="M10 47.2 C23 42.8 40 48.8 54 41.8 L54 55 L10 55 Z" fill={`url(#${s3Id})`} />
        <path d="M10 35.5 C21 29.5 41 37.5 54 28.5" stroke="#fef3c7" strokeOpacity="0.78" strokeWidth="1.3" strokeLinecap="round" fill="none" />
        <path d="M10 41.5 C22 36.2 40 43.2 54 35.2" stroke="#fed7aa" strokeOpacity="0.36" strokeWidth="0.9" fill="none" />
        <circle cx="32" cy="32" r="20.2" stroke="#042f2e" strokeOpacity="0.45" strokeWidth="1.6" fill="none" />
      </g>

      <path d="M11 40.5 C16.5 48.5 34.5 47.5 46.5 37.5 C52.2 32.8 55 26.8 54.2 21.8" stroke={`url(#${orbitId})`} strokeWidth="1.6" strokeLinecap="round" fill="none" />
      <circle cx="32" cy="32" r="20.5" stroke="#5eead4" strokeOpacity="0.45" strokeWidth="1.2" />
      <circle cx="24" cy="24" r="3.4" fill="#042f2e" fillOpacity="0.55" />
      <path d="M24 19.6 L25.1 22.9 L28.4 24 L25.1 25.1 L24 28.4 L22.9 25.1 L19.6 24 L22.9 22.9 Z" fill="#f0fdfa" />
    </svg>
  )
}
