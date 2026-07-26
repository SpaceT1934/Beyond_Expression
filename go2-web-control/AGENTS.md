# Go2 Web Controller: Agent Guide

This file applies to `tools/go2_web_control/` and supplements the repository-level
`AGENTS.md`.

## Purpose and scope

This directory contains a deliberately small, local-only controller for a real
Unitree Go2. The Mac runs FastAPI and talks to the robot through the DimOS
`UnitreeWebRTCConnection`. The browser is a thin Chinese-language teleoperation
UI.

Do not turn this directory into a second general-purpose DimOS stack. Mapping,
localization, navigation, cloud coordination, and ESP32 audio should be added as
well-defined integrations while the local motion safety path remains small.

The user has explicitly preferred not to modify robot firmware or robot-side
code. Preserve that constraint unless the user later changes it.

## Safety invariants

Changes must preserve all of these:

1. Bind the web service to `127.0.0.1` by default. Never expose port `8765` to
   the LAN or internet without explicit authorization and authentication.
2. Startup and connection must leave the controller e-stopped. Connecting must
   never cause translation or rotation.
3. Arming must be explicit. An e-stop must never auto-rearm.
   Arming uses a server-issued single-use token. E-stop, posture changes,
   disconnect, and reconnect invalidate all previously issued tokens; reject
   missing, stale, duplicate, and replayed arm requests.
4. Send a zero `Twist` before disconnecting, changing posture, disabling remote
   control, or handling an error.
5. Preserve the backend deadman timeout. If no control frame arrives for
   350 ms, stop motion.
6. Preserve browser-side stop behavior on key release, pointer release,
   pointer cancellation, blur, page hide, and WebSocket close.
7. Clamp all nonzero commands on the server. Current maxima are `1.0 m/s`
   linear and `2.0 rad/s` yaw.
8. Keep the original Unitree remote available as an independent physical
   e-stop. Software behavior must not be described as a safety guarantee.
9. Never run nonzero-motion integration tests unless the user has explicitly
   confirmed the physical area is safe in the current session.
10. Do not silently weaken, bypass, or misrepresent obstacle avoidance.

When diagnosing a hung service, stop or e-stop first, resolve the exact PID
listening on `127.0.0.1:8765`, send `SIGTERM`, wait a bounded interval, and use
`SIGKILL` only for that verified PID if required. Never use broad Python kill
patterns.

## Secrets and network configuration

- The robot AES key belongs only in macOS Keychain.
- Never print, log, document, commit, transmit, or place the AES key in an API
  response.
- Current Keychain lookup: account `jan`, service `dimos-unitree-aes`.
- Default robot address: `192.168.123.161` over direct Ethernet. Override it
  with `GO2_ROBOT_IP` when a different transport/address is intentional.
- Prefer moving these values to environment-backed configuration rather than
  adding more hardcoded deployment values.
- Do not open inbound router ports or expose the FastAPI service publicly.
- A future cloud connection should be outbound TLS from a local gateway. Cloud
  loss must stop motion locally.

## Current behavior

`server.py` owns one `RobotController` and one WebRTC driver:

- `connect()` enables and verifies onboard obstacle avoidance, disables API
  remote-command takeover, sends zero motion, and remains e-stopped.
- `arm()` balances the robot, enables avoidance API takeover, then permits
  motion.
- `estop()` sends zero, invokes movement stop, and releases avoidance API
  takeover.
- `drive()` clamps body-frame `x`, `y`, and `yaw`.
- `/ws/control` applies the 350 ms deadman timeout.

`static/index.html`:

- sends held-key vectors every 80 ms;
- maps `W/S` to longitudinal motion, `Q/E` to lateral motion, and `A/D` to yaw;
- uses a `0.1–1.0` speed slider;
- sets yaw speed to twice the selected linear speed;
- stores only the selected speed in browser `localStorage`.
- starts the camera only after an explicit “开启图传” click.

## Camera streaming

The Go2 front camera is received through the existing robot WebRTC session.
`server.py` accepts up to 30 FPS from the source, resizes frames to at most
960 pixels wide, encodes JPEG with Pillow, and exposes snapshot and MJPEG
endpoints. The robot's negotiated source frame rate may be lower.

- Do not create a second WebRTC connection solely for video.
- Keep camera startup explicit so video does not consume bandwidth by default.
- Stop and dispose the camera subscription before disconnecting the driver.
- Keep JPEG work bounded; do not encode full-rate, full-resolution frames on the
  WebRTC event-loop thread.
- Camera failure must not disable e-stop or block zero-motion commands.
- Treat the feed as a driving aid, not a safety sensor. Network video can lag,
  freeze, or omit hazards.

AprilTag recognition uses OpenCV's `DICT_APRILTAG_36h11` detector in the camera
processing worker. It returns ID, pixel corners, center, and a reference pose,
and draws an overlay on the MJPEG feed. Pose estimation undistorts corners with
the checked-in Go2 fisheye calibration and uses the user-configured physical
black-square edge length. The pose is in the OpenCV optical frame (`x` right,
`y` down, `z` forward). Treat it as reference-only until measured ground-truth
validation is complete; do not call it robot or map localization.

Pose output also includes `bearing_deg` (tag-center bearing) and
`facing_yaw_deg`, computed from the tag-plane normal after orienting that normal
toward the camera. RPY yaw is in-plane tag rotation and must not be used as the
robot-facing error.

AprilTag following is an opt-in Mac-side visual-servo loop. It locks the first
valid visible tag, aims the camera toward it, and maintains a bounded target
distance. Preserve these constraints:

- following requires an already armed controller and an initially valid pose;
- forward motion is capped at `0.45 m/s`, reverse and lateral motion at
  `0.30 m/s`, and yaw at `1.0 rad/s`;
- camera-frame horizontal error primarily commands body-frame lateral motion;
  large bearing error may add bounded yaw, and close range commands a minimum
  reverse speed so static friction does not silently defeat backing away;
- safe following treats lateral error within 5 cm as centered; outside that
  band it commands at least `0.15 m/s` laterally. Forward/reverse correction
  outside the distance band commands at least `0.16 m/s`, avoiding ineffective
  weight shifts below the practical gait threshold;
- safe following first uses forward/reverse and lateral motion to enter the
  `0.4 m` target position band, requires three stable control cycles, and only then
  rotates in place until `facing_yaw_deg` is within ±5 degrees. Once aligned,
  it preserves that heading while trimming position and does not re-enter the
  rotation phase until the error reaches 10 degrees. It limits per-update
  angle changes and holds the last valid tag pose for at most 350 ms across
  brief detector dropouts;
- each activation owns a distinct generation token and stop event so a thread
  from a previous activation cannot resume after following is enabled again;
- a missing or older-than-`0.50 s` pose emits zero motion;
- e-stop, disconnect, posture changes, explicit browser stop, manual drive, and
  closing the camera view disable following;
- the WebSocket receive timeout still stops stale manual control, while the
  visual loop has its own frame-age deadman;
- never enable or motion-test following without fresh physical-area safety
  confirmation from the user.

Precision following is a separate, explicitly confirmed mode. It temporarily
switches to `StaticWalk`, bypasses the obstacle-avoidance velocity path, and
publishes direct sport commands.

- Never make precision mode the default.
- Require `confirm_no_avoidance=true` for every activation.
- Limit direct linear/lateral commands to `0.15 m/s`.
- Move only one axis at a time using 120 ms pulses followed by 280 ms stops.
- Prioritize lateral centering before forward/back distance correction.
- Stop and restore `FreeWalk` plus avoidance takeover after 30 seconds.
- Tag loss, stale video, manual drive, browser stop/blur, e-stop, posture
  changes, disconnect, and reconnect must send a direct-sport zero command
  before leaving precision mode.
- Failure to restore the safe motion path must leave the controller e-stopped.
- Direct sport messages must be scheduled on the driver's WebRTC event loop;
  calling the aiortc data channel directly from the tracking thread fails with
  “no current event loop” and can strand the robot outside the safe path.
- Restoring the safe path must re-enter `FreeWalk`, enable and read back
  obstacle avoidance, then enable avoidance API takeover only when still armed.

## Connection watchdog

The controller checks the actual WebRTC peer/data-channel state and camera frame
age once per second. A closed data channel can trigger a full Mac-side
connection replacement. A video-only stall restarts only the camera path and
disables tracking, preserving a healthy control data channel.

- Recovery must set local e-stop and disable tracking before discarding the old
  session.
- Recovery success must remain e-stopped and must never restore arming or
  tracking automatically.
- Before creating a replacement WebRTC session, confirm that the robot IP is
  reachable. Unreachable or failed attempts use exponential backoff capped at
  30 seconds; do not create repeated half-open peers while the Mac is on the
  wrong network.
- An explicit user disconnect suppresses automatic reconnection.
- Status must distinguish the presence of a Python driver object from a truly
  open, validated data channel.
- Keep the manual `/api/reconnect` path as a safe fallback.

## Known concurrency risk

Some `RobotController` paths still hold a `threading.RLock` while performing
blocking WebRTC calls. `/api/status` is dispatched off the event-loop thread,
browser polling is single-flight, and `arm()` no longer holds the state lock
across robot calls. E-stop invalidates an in-progress arm generation before
sending stop commands. A stalled driver call can still delay the physical stop
command even while the UI remains responsive.

Do not add more long-running work under this lock. The preferred refactor is:

1. a single serialized robot-command worker;
2. bounded timeouts for every request/reply operation;
3. an immutable status snapshot readable without waiting on the driver;
4. cancellation and reconnect behavior that always emits zero motion first.

Treat this as the highest-priority reliability debt.

## Obstacle avoidance semantics

The current controller enables the onboard obstacle-avoidance service and, when
armed, routes remote velocity commands through its API. This may stop or adjust
motion around some detected obstacles.

Do not claim that this provides:

- complete autonomous avoidance;
- global path planning;
- stair or cliff protection;
- reliable detection of glass, thin poles, low objects, or moving people;
- navigation to a coordinate.

Mapping and goal navigation must remain separate, explicitly testable features.

## Audio status

Audio endpoints are diagnostic, not a production announcement subsystem.

Observed on the current robot:

- AudioHub list, upload, custom playback, and builtin playback return code `0`.
- The uploaded test is named `go2_voice_test`.
- No sound was heard.
- VUI volume reads `0`.
- Setting volume to `7` or `10` returns code `0`, but reading it again still
  returns `0`.

Do not report the native speaker as working until a human confirms audible
output. Do not use native audio for critical warnings.

The preferred roadmap is an ESP32-S3 with an I2S amplifier and external speaker.
Keep TTS on the Mac or cloud; let the ESP32 receive or download audio and play
it. The ESP32 should join the same local network as the Mac, or manage its own
AP+STA mode. Do not modify Go2 routing just to bridge an ESP32 subnet.

## Cloud design boundary

Suitable for cloud transport:

- TTS generation and audio delivery;
- telemetry and status;
- logging;
- high-level task requests.

Keep local:

- held-key motion;
- velocity limits;
- deadman handling;
- e-stop;
- final Mac-to-Go2 WebRTC link.

Use persistent MQTT-over-TLS or WSS, per-device credentials, timestamps/nonces,
rate limits, and short-lived audio URLs. Never stream raw browser control
directly to the robot without the local safety gateway.

## Development workflow

Run syntax validation after server changes:

```bash
/Users/jan/dimos/.venv/bin/python -m py_compile \
  tools/go2_web_control/server.py
```

Read-only smoke checks:

```bash
curl --max-time 3 http://127.0.0.1:8765/api/status
lsof -nP -iTCP:8765 -sTCP:LISTEN
```

Before restarting a connected service, e-stop first. After restart, verify:

1. `/api/status` responds promptly;
2. connection starts e-stopped;
3. no movement command was sent;
4. the browser reports `STOP`;
5. WebSocket disconnect and page blur still stop motion.

Do not auto-arm as part of a generic test. Only restore a previously armed
interactive session when the user is actively controlling the robot and the
physical safety context is still valid.

## Code and UI conventions

- Follow the repository-level typing and import rules.
- Keep the UI dependency-free unless a real requirement justifies a framework.
- Keep user-facing UI text in concise Simplified Chinese.
- Keep API errors actionable but never include secrets.
- Use `asyncio.to_thread` only as a bridge; do not assume it makes an
  unbounded blocking driver call safe.
- Validate robot acknowledgements and read values back when possible. A status
  code of `0` is not sufficient if the state does not change.
- Update `README.md` whenever endpoints, speed limits, network assumptions,
  safety behavior, or confirmed hardware capabilities change.
