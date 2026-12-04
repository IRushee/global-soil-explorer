import React, { useId } from 'react'

interface BrandLogoProps {
  className?: string
  title?: string
}

/** Custom soil-horizon globe vector emblem for Global Soil Explorer. */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  className = 'w-6 h-6',
  title = 'Global Soil Explorer',
}) => {
  const uid = useId().replace(/:/g, '')
  const bgId = `gse-bg-${uid}`
  const ringId = `gse-ring-${uid}`
  const clipId = `gse-clip-${uid}`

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
        <linearGradient id={bgId} x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0f172a" />
          <stop offset="100%" stopColor="#042f2e" />
        </linearGradient>
        <linearGradient id={ringId} x1="10" y1="10" x2="54" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2dd4bf" />
          <stop offset="55%" stopColor="#0d9488" />
          <stop offset="100%" stopColor="#d97706" />
        </linearGradient>
        <clipPath id={clipId}>
          <circle cx="32" cy="32" r="21" />
        </clipPath>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${bgId})`} stroke={`url(#${ringId})`} strokeWidth="2.4" />
      <g clipPath={`url(#${clipId})`}>
        <rect x="11" y="11" width="42" height="22" fill="#0f766e" opacity="0.28" />
        <path d="M10 31 Q21 27.5 32 30.5 T54 29.5 L54 38 L10 38 Z" fill="#b45309" />
        <path d="M10 37.5 Q22 35 33 38 T54 37 L54 45 L10 45 Z" fill="#92400e" />
        <path d="M10 44.5 Q22 42.5 34 45 T54 44 L54 54 L10 54 Z" fill="#451a03" />
        <path d="M10 31 Q21 27.5 32 30.5 T54 29.5" stroke="#fde68a" strokeWidth="1.4" strokeLinecap="round" fill="none" opacity="0.85" />
        <ellipse cx="32" cy="32" rx="10.5" ry="21" stroke="#5eead4" strokeWidth="1.3" opacity="0.8" fill="none" />
        <line x1="32" y1="11" x2="32" y2="53" stroke="#5eead4" strokeWidth="1.15" opacity="0.65" />
        <path d="M13 23.5 Q32 26.8 51 23.5" stroke="#5eead4" strokeWidth="1.2" opacity="0.75" fill="none" />
      </g>
      <circle cx="32" cy="32" r="21" stroke="#2dd4bf" strokeWidth="2" fill="none" />
      <circle cx="32" cy="30.5" r="3.1" fill="#2dd4bf" stroke="#0f172a" strokeWidth="1.4" />
    </svg>
  )
}
