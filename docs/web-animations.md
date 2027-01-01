# Bounded resumable Web Animations

The actual Svelte runtime deployed by Mermaid Live calls
`Element.animate` to run its delay, intro and outro transitions; this
previously caused a genuine missing-function rejection
(`CKbwcOHK.js:2:13024` in the captured deployment). Stasis now implements
a cooperative, guest-resident subset rather than claiming a compositor.

* Array keyframes can be empty (a genuine timing-only delay), one final
  frame with a compatible computed underlying value, or multiple frames
  covering the full interval. Linear sampling of supported numeric CSS
  values and compatible transform lists produces observable intermediate
  styles. Constant/discrete overflow and visibility are also supported.
* The effect is applied as an overlay to the native layout transfer; it
  does not rewrite the author's inline style attribute or emit synthetic
  DOM attribute mutations. The native cascade resolves the overlay and
  honors important declarations. Native geometry actually changes when
  animated dimensions or supported transforms change.
* Animation state, effect, timers, start/hold times, lazy completion
  promises and handlers belong to the snapshotable guest. Cooperative
  ticks sample the explicit host clock: late frames can be skipped rather
  than replaying every elapsed frame. `playState`, `currentTime`, pause,
  play, finish, cancel, `finished`, `onfinish` and `oncancel` preserve
  real state/lifecycle for this subset. A zero-duration animation
  completes on a task, including its real finish callback.
* Cancelling removes the effect overlay, restores the underlying native
  CSS values, cancels the pending timer, and rejects an observed pending
  completion promise. Finished forwards-fill effects retain their actual
  sampled styles until cancelled; they also retain their bounded
  registry slot.
* The subset accepts one iteration, normal direction, linear timing
  (Svelte supplies pre-eased frames), zero end delay, nonnegative finite
  timing up to 120 seconds, replace composition, and compatible units/
  transforms only. Unsupported properties, sparse frames, nonlinear
  easing, incompatible transform interpolation, unresolved seeks,
  non-unit playback rate, custom timelines and non-array keyframes are
  explicitly rejected rather than approximated.
* At most 128 frames and 16 properties per effect, 64 admitted effects
  globally, 16 per target, 4,096 numeric/value cost per effect and 32,768
  aggregate, bounded string values and transform functions. Effect data
  is copied and frozen; animation state and sample bookkeeping are
  private. No new host function, network authority or external media
  is added.

The measured regression exercises actual native width and transformed
position (100→150→200 px and 0→10→20 px), opacity (0→0.5→1), unchanged
author style/attribute observer records, active animation identity,
finish event and promise after a cold restore, cancel restoration,
pause and restart, important declaration precedence, timing-only and
zero-duration callbacks, and rejection of unsupported inputs.

This is not complete Web Animations API support, a compositor, CSS
animation/transition parity, or proof of the full Mermaid workflow.

### Computed opacity range

The genuine deployed Mermaid Svelte transition emits opacity keyframes
outside [0,1] when its easing overshoots. CSS Color 4 specifies that these
are valid specified values and clamp in computed values; rejecting them
stopped the real diagram update after the editor had accepted the keyboard
edit. The bounded numeric parser now retains authored number/percentage
opacity keyframes and clamps their computed numeric values, without
relaxing any general size, property or animation budget. A focused cold
regression preserves authored -0.2/120%, computed 0→0.5→1 and inline style
identity. Four targeted animation tests passed. See
https://www.w3.org/TR/css-color-4/#transparency.
