import { useCallback } from 'react';
import { Link, useNavigate, type LinkProps, type To } from 'react-router-dom';

const motion = matchMedia('(prefers-reduced-motion: no-preference)');

export function canTransition() {
  return typeof document.startViewTransition === 'function' && motion.matches;
}

export function PageLink(props: LinkProps) {
  return <Link viewTransition={canTransition()} {...props} />;
}

export function usePageNavigate() {
  const navigate = useNavigate();
  return useCallback((to: To) => navigate(to, { viewTransition: canTransition() }), [navigate]);
}
