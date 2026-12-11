'use client';
import {useEffect,useLayoutEffect,useRef} from 'react';
import './Topography.css';
import {startEngine} from './topography-engine.mjs';
import {mountGraphics} from './renderer-host.mjs';
const MAX_CELLS = 200000;
const DIRECTIONS = { forward: [0, 1], backward: [0, -1], left: [-1, 0], right: [1, 0] };
const HOVER_EFFECTS = ['lift', 'trace', 'light'];
const MARKER_STYLES = { plus: 0, dots: 1 };
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const Topography = ({
  color = '#4f7cff',
  lineCount = 22,
  lineWidth = 1.2,
  majorLines = true,
  elevation = 1,
  foreground = 0.2,
  scale = 1,
  detail = 0.35,
  tilt = 32,
  speed = 0.25,
  direction = 'forward',
  morph = 0.2,
  glow = 0.6,
  depthOfField = 0.4,
  fog = 0.35,
  brightness = 1,
  opacity = 1,
  mouseInteraction = true,
  hoverEffect = 'lift',
  mouseRadius = 1,
  mouseStrength = 0.6,
  trail = 0.3,
  parallax = 0.5,
  clickEffect = 'pulse',
  markers = 'none',
  glitch = 0,
  intro = true,
  lightMode = false,
  dpr = 1,
  maxFps = 60,
  maxCells = MAX_CELLS,
  adaptiveQuality = false,
  debugPerformance = false,
  preferWorker = false,
  adaptiveBloom = false,
  className = '',
  style = undefined
}) => {
  const containerRef = useRef(null);
  const hostRef = useRef(null);
  const settings = {
    color,
    lineCount: clamp(lineCount, 2, 80),
    lineWidth: Math.max(0.2, lineWidth),
    majorLines,
    elevation: clamp(elevation, 0, 3),
    foreground: clamp(foreground, 0, 1),
    scale: clamp(scale, 0.2, 5),
    detail: clamp(detail, 0, 1),
    tilt: clamp(tilt, 12, 90),
    speed,
    direction: DIRECTIONS[direction] ?? DIRECTIONS.forward,
    morph: Math.max(0, morph),
    glow: Math.max(0, glow),
    depthOfField: clamp(depthOfField, 0, 1),
    fog: clamp(fog, 0, 1),
    brightness: Math.max(0, brightness),
    opacity: clamp(opacity, 0, 1),
    mouseInteraction,
    hoverEffect: HOVER_EFFECTS.includes(hoverEffect) ? hoverEffect : 'lift',
    mouseRadius: Math.max(0.1, mouseRadius),
    mouseStrength: Math.max(0, mouseStrength),
    trail: clamp(trail, 0, 1),
    parallax: clamp(parallax, 0, 1),
    clickEffect,
    markers: MARKER_STYLES[markers] ?? -1,
    glitch: clamp(glitch, 0, 1),
    intro,
    lightMode,
    dpr,
    maxFps: clamp(maxFps, 1, 120),
    maxCells: clamp(maxCells, 1000, MAX_CELLS),
    adaptiveQuality,
    debugPerformance,
    adaptiveBloom
  };
  const settingsRef = useRef(settings);
  useLayoutEffect(() => {settingsRef.current=settings;hostRef.current?.update(settings);});
  useEffect(() => {
    const host=mountGraphics(containerRef.current,{settings:settingsRef.current,startEngine,preferWorker,
      createWorker:()=>new Worker(new URL('./topography.worker.mjs',import.meta.url),{type:'module'})});
    hostRef.current=host;return ()=>{host.dispose();hostRef.current=null;};
  },[preferWorker]);
  return <div ref={containerRef} className={`topography-container ${className}`.trim()} style={style}/>;
};
export default Topography;
