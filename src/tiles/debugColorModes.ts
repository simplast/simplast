/** Color mode constants exported by 3d-tiles-renderer@0.3.x DebugTilesPlugin. */
import {
  CUSTOM_COLOR,
  DEPTH,
  DISTANCE,
  GEOMETRIC_ERROR,
  IS_LEAF,
  NONE,
  RANDOM_COLOR,
  RANDOM_NODE_COLOR,
  RELATIVE_DEPTH,
  SCREEN_ERROR,
} from "3d-tiles-renderer";

export const DEBUG_COLOR_MODES: Record<string, number> = {
  NONE,
  SCREEN_ERROR,
  GEOMETRIC_ERROR,
  DISTANCE,
  DEPTH,
  RELATIVE_DEPTH,
  IS_LEAF,
  RANDOM_COLOR,
  RANDOM_NODE_COLOR,
  CUSTOM_COLOR,
  /** Present in runtime 0.3.40 but omitted from published .d.ts */
  LOAD_ORDER: 10,
};
