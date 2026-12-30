// Facade re-exporting all modular computer-vision pipelines for Blokus AR Coach
export {
  alignQuadToPrev,
  computeHomography,
  convexHull,
  cross2d,
  invert3x3,
  projectPoint,
  simplifyHullToQuad,
} from './geometry.js';

export {
  classifyCellProbs,
  deltaE,
  rgbToHsv,
  rgbToLab,
  sampleCellRgb,
  scanBoardDetailed,
  scanBoardFromImageData,
  TemporalGridStabilizer,
} from './color_scan.js';

export {
  detectBoardQuad,
  MotionGate,
  QuadTracker,
  renderSyntheticTabletop,
} from './board_tracker.js';

export { scanSpreadPiecesFromImageData } from './piece_scanner.js';
