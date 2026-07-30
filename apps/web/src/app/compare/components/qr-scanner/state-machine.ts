'use client';

import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { Point } from './decoders/types';

export type OverlayState =
  | 'idle'
  | 'searching'
  | 'acquiring'
  | 'tracking'
  | 'reacquire';

export interface OverlayStateValue {
  state: OverlayState;
  /** Points captured at the moment of initial acquire — used for the brief
   * `acquiring` yellow flash. After transition to `tracking`, the live quad
   * is read from `pointsRef` consumed by the canvas overlay. */
  cornerPoints: Point[] | null;
}

type Action =
  | { type: 'START_SEARCHING' }
  | { type: 'ACQUIRE'; points: Point[] }
  | { type: 'TRACK' }
  | { type: 'REACQUIRE' }
  | { type: 'TRACK_AGAIN' }
  | { type: 'RESET' };

const initialState: OverlayStateValue = { state: 'idle', cornerPoints: null };

function reducer(state: OverlayStateValue, action: Action): OverlayStateValue {
  switch (action.type) {
    case 'START_SEARCHING':
      if (state.state === 'acquiring') return state;
      return { state: 'searching', cornerPoints: null };
    case 'ACQUIRE':
      if (state.state === 'tracking' || state.state === 'reacquire') return state;
      return { state: 'acquiring', cornerPoints: action.points };
    case 'TRACK':
      return { state: 'tracking', cornerPoints: state.cornerPoints };
    case 'REACQUIRE':
      if (state.state !== 'tracking') return state;
      return { state: 'reacquire', cornerPoints: state.cornerPoints };
    case 'TRACK_AGAIN':
      if (state.state !== 'reacquire') return state;
      return { state: 'tracking', cornerPoints: state.cornerPoints };
    case 'RESET':
      return { state: 'searching', cornerPoints: null };
    default:
      return state;
  }
}

export function useOverlayStateMachine() {
  const [value, dispatch] = useReducer(reducer, initialState);
  const acquiringTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const startSearching = useCallback(() => {
    if (acquiringTimerRef.current) {
      clearTimeout(acquiringTimerRef.current);
      acquiringTimerRef.current = null;
    }
    dispatch({ type: 'START_SEARCHING' });
  }, []);

  const acquire = useCallback((points: Point[]) => {
    if (acquiringTimerRef.current) clearTimeout(acquiringTimerRef.current);
    dispatch({ type: 'ACQUIRE', points });
    acquiringTimerRef.current = setTimeout(() => {
      dispatch({ type: 'TRACK' });
      acquiringTimerRef.current = null;
    }, 100);
  }, []);

  const reacquire = useCallback(() => dispatch({ type: 'REACQUIRE' }), []);
  const trackAgain = useCallback(() => dispatch({ type: 'TRACK_AGAIN' }), []);

  const reset = useCallback(() => {
    if (acquiringTimerRef.current) {
      clearTimeout(acquiringTimerRef.current);
      acquiringTimerRef.current = null;
    }
    dispatch({ type: 'RESET' });
  }, []);

  useEffect(() => {
    return () => {
      if (acquiringTimerRef.current) clearTimeout(acquiringTimerRef.current);
    };
  }, []);

  return {
    state: value.state,
    cornerPoints: value.cornerPoints,
    startSearching,
    acquire,
    reacquire,
    trackAgain,
    reset,
  };
}