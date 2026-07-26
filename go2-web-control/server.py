#!/usr/bin/env python3
"""Local-only web controller for a Unitree Go2 over DimOS WebRTC."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from io import BytesIO
import json
import math
import os
import re
import secrets
import socket
import subprocess
import threading
import time
from pathlib import Path
from typing import Any
from urllib import error as urllib_error
from urllib import request as urllib_request

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, Response, StreamingResponse
import cv2
import numpy as np
from PIL import Image as PILImage
from pydantic import BaseModel

from dimos.msgs.geometry_msgs.Twist import Twist
from dimos.msgs.geometry_msgs.Vector3 import Vector3
from dimos.robot.unitree.connection import UnitreeWebRTCConnection
from dimos.robot.unitree.go2.connection import _camera_info_static
from unitree_webrtc_connect.webrtc_audiohub import WebRTCAudioHub
from unitree_webrtc_connect.constants import (
    AUDIO_API,
    DATA_CHANNEL_TYPE,
    RTC_TOPIC,
    SPORT_CMD_MCF,
)


ROBOT_IP = os.getenv("GO2_ROBOT_IP", "192.168.123.161")
NAVIGATION_BASE_URL = os.getenv("GO2_NAVIGATION_BASE_URL", "http://127.0.0.1:7779")
NAVIGATION_MAX_DISTANCE_M = 2.0
NAVIGATION_REQUEST_TIMEOUT_S = 3.0
NAVIGATION_CANCEL_TIMEOUT_S = 0.20
NAVIGATION_START_TIMEOUT_S = 90.0
NAVIGATION_DIMOS_ROOT = Path("/Users/jan/dimos")
NAVIGATION_DIMOS_BIN = NAVIGATION_DIMOS_ROOT / ".venv/bin/dimos"
NAVIGATION_BLUEPRINT = "unitree-go2-mls-htc"
NAVIGATION_START_LOG = Path("/tmp/go2-navigation-start.log")
MANUAL_DEADMAN_TIMEOUT_S = 0.35
DRIVER_CMD_VEL_TIMEOUT_S = 0.50
MAX_LINEAR_MPS = 1.00
MAX_ANGULAR_RPS = 2.00
KEYCHAIN_ACCOUNT = "jan"
KEYCHAIN_SERVICE = "dimos-unitree-aes"
STATIC_DIR = Path(__file__).with_name("static")
AUDIO_TEST_PATH = Path("/tmp/go2_voice_test.wav")
CAMERA_FPS = 15
CAMERA_MAX_WIDTH = 800
CAMERA_JPEG_QUALITY = 68
APRILTAG_FAMILY = "36h11"
APRILTAG_DEFAULT_SIZE_M = 0.15
TRACKING_TARGET_DISTANCE_M = 0.40
TRACKING_MAX_LINEAR_MPS = 0.45
TRACKING_MAX_REVERSE_MPS = 0.30
TRACKING_MAX_LATERAL_MPS = 0.30
TRACKING_MAX_ANGULAR_RPS = 1.00
SAFE_MIN_FORWARD_MPS = 0.20
SAFE_MIN_REVERSE_MPS = 0.20
SAFE_MIN_LATERAL_MPS = 0.20
SAFE_LATERAL_DEADBAND_M = 0.05
TRACKING_FACING_TOLERANCE_DEG = 5.0
TRACKING_FACING_REENGAGE_DEG = 10.0
TRACKING_FACING_MAX_UPDATE_DEG = 8.0
TRACKING_MIN_ANGULAR_RPS = 0.80
TRACKING_POSITION_STABLE_CYCLES = 3
TRACKING_FRAME_TIMEOUT_S = 0.50
TRACKING_TAG_HOLD_S = TRACKING_FRAME_TIMEOUT_S
TRACKING_CONTROL_PERIOD_S = 0.10
CAMERA_STALE_TIMEOUT_S = 2.0
CAMERA_RESTART_COOLDOWN_S = 5.0
CONNECTION_WATCHDOG_PERIOD_S = 1.0
RECONNECT_COOLDOWN_S = 5.0
RECONNECT_MAX_DELAY_S = 30.0
ROBOT_REACHABILITY_TIMEOUT_S = 1.2
PRECISION_TRACKING_TIMEOUT_S = 30.0
PRECISION_PULSE_S = 0.12
PRECISION_SETTLE_S = 0.28
PRECISION_LINEAR_MPS = 0.15
PRECISION_LATERAL_MPS = 0.15
CAMERA_INFO = _camera_info_static()
CAMERA_MATRIX = CAMERA_INFO.get_K_matrix()
CAMERA_DISTORTION = CAMERA_INFO.get_D_coeffs()


def _zero_twist() -> Twist:
    return Twist(linear=Vector3(0, 0, 0), angular=Vector3(0, 0, 0))


def _navigation_request(
    path: str,
    *,
    method: str = "GET",
    payload: dict[str, Any] | None = None,
    timeout: float = NAVIGATION_REQUEST_TIMEOUT_S,
) -> dict[str, Any]:
    """Call the loopback-only DimOS navigation service with a bounded timeout."""
    body = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib_request.Request(
        f"{NAVIGATION_BASE_URL.rstrip('/')}{path}",
        method=method,
        data=body,
        headers={"Content-Type": "application/json"} if body is not None else {},
    )
    try:
        with urllib_request.urlopen(
            request,
            timeout=timeout,
        ) as response:
            response_body = response.read()
    except urllib_error.HTTPError as exc:
        try:
            detail = json.loads(exc.read().decode("utf-8")).get("error")
        except (UnicodeDecodeError, json.JSONDecodeError, AttributeError):
            detail = None
        raise RuntimeError(detail or f"导航服务返回 HTTP {exc.code}") from exc
    except (urllib_error.URLError, TimeoutError) as exc:
        raise RuntimeError("本地导航服务不可用，请确认 7779 服务已启动") from exc

    if not response_body:
        return {"ok": True}
    try:
        data = json.loads(response_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise RuntimeError("导航服务返回了无效数据") from exc
    if not isinstance(data, dict):
        raise RuntimeError("导航服务返回了无效数据")
    return data


_navigation_goal_active = threading.Event()
_navigation_start_lock = threading.Lock()
_navigation_starting = False
_navigation_start_error = ""


def _cancel_navigation_best_effort(*, force: bool = False) -> None:
    """Cancel autonomous navigation without delaying a local stop on failure."""
    if not force and not _navigation_goal_active.is_set():
        return
    try:
        _navigation_request(
            "/api/navigation/cancel",
            method="POST",
            payload={},
            timeout=NAVIGATION_CANCEL_TIMEOUT_S,
        )
    except RuntimeError:
        pass
    finally:
        _navigation_goal_active.clear()


def _navigation_launcher_status() -> dict[str, Any]:
    with _navigation_start_lock:
        return {
            "starting": _navigation_starting,
            "start_error": _navigation_start_error,
        }


def _navigation_port_is_open() -> bool:
    try:
        with socket.create_connection(("127.0.0.1", 7779), timeout=0.25):
            return True
    except OSError:
        return False


def _start_navigation_service_worker() -> None:
    global _navigation_start_error, _navigation_starting
    try:
        if not NAVIGATION_DIMOS_BIN.is_file():
            raise RuntimeError(f"找不到 DimOS 命令：{NAVIGATION_DIMOS_BIN}")
        if _navigation_port_is_open():
            raise RuntimeError("端口 7779 已被其他进程占用")

        env = os.environ.copy()
        # Pass the key only through the child environment. Never place it in
        # argv, logs, or an API response where it would be exposed.
        env["UNITREE_AES_128_KEY"] = _read_aes_key()
        command = [
            str(NAVIGATION_DIMOS_BIN),
            "--robot-ip",
            ROBOT_IP,
            "run",
            NAVIGATION_BLUEPRINT,
            "--daemon",
        ]
        NAVIGATION_START_LOG.parent.mkdir(parents=True, exist_ok=True)
        with NAVIGATION_START_LOG.open("ab", buffering=0) as output:
            process = subprocess.Popen(
                command,
                cwd=NAVIGATION_DIMOS_ROOT,
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=output,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )

        deadline = time.monotonic() + NAVIGATION_START_TIMEOUT_S
        while time.monotonic() < deadline:
            try:
                result = _navigation_request(
                    "/api/navigation/status",
                    timeout=0.75,
                )
                if result.get("ready") or _navigation_port_is_open():
                    with _navigation_start_lock:
                        _navigation_start_error = ""
                    return
            except RuntimeError:
                pass
            return_code = process.poll()
            if return_code not in (None, 0):
                raise RuntimeError(
                    f"DimOS 导航启动失败（退出码 {return_code}），"
                    f"日志：{NAVIGATION_START_LOG}"
                )
            time.sleep(1.0)
        raise RuntimeError(
            f"导航服务在 {NAVIGATION_START_TIMEOUT_S:.0f} 秒内未就绪，"
            f"日志：{NAVIGATION_START_LOG}"
        )
    except Exception as exc:
        with _navigation_start_lock:
            _navigation_start_error = str(exc)
    finally:
        with _navigation_start_lock:
            _navigation_starting = False


def _begin_navigation_service_start() -> dict[str, Any]:
    global _navigation_start_error, _navigation_starting
    with _navigation_start_lock:
        if _navigation_starting:
            return {"ok": True, "starting": True}
        _navigation_starting = True
        _navigation_start_error = ""
    thread = threading.Thread(
        target=_start_navigation_service_worker,
        name="go2-navigation-launcher",
        daemon=True,
    )
    thread.start()
    return {"ok": True, "starting": True}


def _read_aes_key() -> str:
    result = subprocess.run(
        [
            "security",
            "find-generic-password",
            "-a",
            KEYCHAIN_ACCOUNT,
            "-s",
            KEYCHAIN_SERVICE,
            "-w",
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    key = result.stdout.strip()
    if not re.fullmatch(r"[0-9a-fA-F]{32}", key):
        raise RuntimeError("Invalid Unitree AES key in macOS Keychain")
    return key


class RobotController:
    def __init__(self) -> None:
        self._driver: UnitreeWebRTCConnection | None = None
        self._lock = threading.RLock()
        self._motion_lock = threading.Lock()
        self._connection_operation_lock = threading.Lock()
        self._watchdog_stop = threading.Event()
        self._watchdog_thread: threading.Thread | None = None
        self._manual_disconnect = True
        self._reconnecting = False
        self._connection_state = "未连接"
        self._last_reconnect_at = 0.0
        self._next_reconnect_at = 0.0
        self._reconnect_failures = 0
        self._last_camera_restart_at = 0.0
        self._estopped = True
        self._avoidance_enabled: bool | None = None
        self._avoidance_api_control = False
        self._action_generation = 0
        self._arm_in_progress = False
        self._arm_token = secrets.token_urlsafe(24)
        self._last_error = ""
        self._camera_condition = threading.Condition()
        self._camera_subscription: Any | None = None
        self._camera_driver: UnitreeWebRTCConnection | None = None
        self._camera_video_enabled = False
        self._camera_viewers = 0
        self._camera_jpeg: bytes | None = None
        self._camera_sequence = 0
        self._camera_last_frame_at = 0.0
        self._camera_error = ""
        self._camera_input_condition = threading.Condition()
        self._camera_pending_frame: np.ndarray | None = None
        self._camera_worker: threading.Thread | None = None
        self._camera_worker_stop = False
        self._apriltag_detections: list[dict[str, Any]] = []
        self._apriltag_updated_at = 0.0
        self._apriltag_size_m = APRILTAG_DEFAULT_SIZE_M
        self._tracking_enabled = False
        self._tracking_mode = "safe"
        self._tracking_tag_id: int | None = None
        self._tracking_state = "关闭"
        self._tracking_position_ema: tuple[float, float] | None = None
        self._tracking_facing_ema_deg: float | None = None
        self._tracking_facing_aligned = False
        self._tracking_position_stable_cycles = 0
        self._precision_started_at = 0.0
        self._precision_pulse_until = 0.0
        self._precision_next_pulse_at = 0.0
        self._precision_pulse_command = (0.0, 0.0, 0.0)
        self._precision_move_id = 0
        self._tracking_generation = 0
        self._tracking_stop = threading.Event()
        self._tracking_thread: threading.Thread | None = None
        detector_parameters = cv2.aruco.DetectorParameters()
        detector_parameters.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
        self._apriltag_detector = cv2.aruco.ArucoDetector(
            cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_APRILTAG_36h11),
            detector_parameters,
        )

    def status(self) -> dict[str, Any]:
        with self._lock:
            driver = self._driver
            transport_connected = self._transport_is_ready(driver)
            result = {
                "connected": transport_connected and not self._reconnecting,
                "transport_connected": transport_connected,
                "reconnecting": self._reconnecting,
                "connection_state": self._connection_state,
                "armed": (
                    transport_connected
                    and not self._reconnecting
                    and not self._estopped
                ),
                "estopped": self._estopped,
                "avoidance_enabled": self._avoidance_enabled,
                "avoidance_api_control": self._avoidance_api_control,
                "arm_in_progress": self._arm_in_progress,
                "arm_token": self._arm_token,
                "reconnect_retry_in_s": round(
                    max(0.0, self._next_reconnect_at - time.monotonic()),
                    1,
                ),
                "robot_ip": ROBOT_IP,
                "max_linear_mps": MAX_LINEAR_MPS,
                "max_angular_rps": MAX_ANGULAR_RPS,
                "error": self._last_error,
                "tracking_enabled": self._tracking_enabled,
                "tracking_mode": self._tracking_mode,
                "tracking_tag_id": self._tracking_tag_id,
                "tracking_state": self._tracking_state,
                "tracking_target_distance_m": TRACKING_TARGET_DISTANCE_M,
                "tracking_facing_tolerance_deg": TRACKING_FACING_TOLERANCE_DEG,
            }
        with self._camera_condition:
            camera_age = (
                time.monotonic() - self._camera_last_frame_at
                if self._camera_last_frame_at > 0
                else None
            )
            camera_stale = (
                self._camera_video_enabled
                and camera_age is not None
                and camera_age > CAMERA_STALE_TIMEOUT_S
            )
            result.update(
                {
                    "camera_active": self._camera_video_enabled,
                    "camera_viewers": self._camera_viewers,
                    "camera_has_frame": self._camera_jpeg is not None,
                    "camera_stale": camera_stale,
                    "camera_frame_age_s": (
                        round(camera_age, 2) if camera_age is not None else None
                    ),
                    "camera_error": self._camera_error,
                    "apriltag_count": len(self._apriltag_detections),
                    "apriltag_ids": [
                        detection["id"] for detection in self._apriltag_detections
                    ],
                }
            )
        return result

    def connect(self) -> None:
        with self._connection_operation_lock:
            with self._lock:
                self._manual_disconnect = False
                if self._transport_is_ready(self._driver):
                    return
            self._replace_connection("正在连接")

    def disconnect(self) -> None:
        with self._connection_operation_lock:
            with self._lock:
                self._manual_disconnect = True
                self._reconnecting = False
                self._connection_state = "已断开"
                driver, self._driver = self._driver, None
                was_precision = self._tracking_mode == "precision"
                self._estopped = True
                self._invalidate_arm_locked()
                self._avoidance_enabled = None
                self._avoidance_api_control = False
            if (
                was_precision
                and driver is not None
                and self._transport_is_ready(driver)
            ):
                self._publish_precision_motion(driver, 0.0, 0.0, 0.0)
            self._disable_tracking(send_zero=False)
            self._stop_camera_locked()
            self._close_driver(driver, send_zero=True)

    def reconnect(self) -> dict[str, Any]:
        """Safely replace the current WebRTC session and remain e-stopped."""
        with self._connection_operation_lock:
            with self._lock:
                self._manual_disconnect = False
            self._replace_connection("手动重新连接")
        return self.status()

    def start_watchdog(self) -> None:
        if self._watchdog_thread is not None and self._watchdog_thread.is_alive():
            return
        self._watchdog_stop.clear()
        self._watchdog_thread = threading.Thread(
            target=self._watchdog_loop,
            name="go2-connection-watchdog",
            daemon=True,
        )
        self._watchdog_thread.start()

    def stop_watchdog(self) -> None:
        self._watchdog_stop.set()
        thread, self._watchdog_thread = self._watchdog_thread, None
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=2.0)

    def _watchdog_loop(self) -> None:
        while not self._watchdog_stop.wait(CONNECTION_WATCHDOG_PERIOD_S):
            with self._lock:
                driver = self._driver
                manual_disconnect = self._manual_disconnect
                reconnecting = self._reconnecting
            if manual_disconnect or reconnecting:
                continue
            reason = ""
            if driver is None:
                reason = "连接不存在"
            elif not self._transport_is_ready(driver):
                reason = "WebRTC 数据通道已断开"
            else:
                with self._camera_condition:
                    camera_active = self._camera_video_enabled
                    last_frame_at = self._camera_last_frame_at
                if (
                    camera_active
                    and last_frame_at > 0
                    and time.monotonic() - last_frame_at
                    > CAMERA_STALE_TIMEOUT_S
                ):
                    if (
                        time.monotonic() - self._last_camera_restart_at
                        >= CAMERA_RESTART_COOLDOWN_S
                    ):
                        self._recover_camera_stream()
                    continue
            if not reason:
                continue
            now = time.monotonic()
            if now < self._next_reconnect_at:
                continue
            if not self._robot_ip_reachable():
                self._defer_reconnect("机器狗 IP 当前不可达")
                continue
            if not self._connection_operation_lock.acquire(blocking=False):
                continue
            try:
                self._replace_connection(f"自动重连：{reason}")
            except Exception:
                # The state and actionable error are already recorded.
                pass
            finally:
                self._connection_operation_lock.release()

    def _replace_connection(self, reason: str) -> None:
        if not self._robot_ip_reachable():
            self._defer_reconnect("机器狗 IP 当前不可达")
            raise RuntimeError(f"无法访问机器狗 {ROBOT_IP}，请检查 Mac 当前网络")
        with self._lock:
            self._reconnecting = True
            self._connection_state = reason
            self._last_error = ""
            self._last_reconnect_at = time.monotonic()
            driver, self._driver = self._driver, None
            can_send_zero = self._transport_is_ready(driver)
            was_precision = self._tracking_mode == "precision"
            self._estopped = True
            self._invalidate_arm_locked()
            self._avoidance_enabled = None
            self._avoidance_api_control = False
        if was_precision and driver is not None and can_send_zero:
            self._publish_precision_motion(driver, 0.0, 0.0, 0.0)
        self._disable_tracking(send_zero=False)
        self._stop_camera_locked()
        self._close_driver(driver, send_zero=can_send_zero)
        new_driver: UnitreeWebRTCConnection | None = None
        try:
            new_driver = UnitreeWebRTCConnection(
                ROBOT_IP,
                aes_128_key=_read_aes_key(),
                obstacle_avoidance_api=True,
            )
            # The browser/server deadman owns the 350 ms stop. The driver's
            # shorter historical 200 ms timer caused stutter during normal
            # browser scheduling jitter, so keep it as a secondary fallback.
            new_driver.cmd_vel_timeout = DRIVER_CMD_VEL_TIMEOUT_S
            self._enable_avoidance(new_driver)
            new_driver.use_obstacle_avoidance_remote_commands(False)
            new_driver.stop_movement()
            with self._lock:
                if self._manual_disconnect:
                    raise RuntimeError("连接请求已取消")
                self._driver = new_driver
                self._estopped = True
                self._avoidance_api_control = False
                self._connection_state = "已连接"
                self._last_error = ""
                self._reconnect_failures = 0
                self._next_reconnect_at = 0.0
                new_driver = None
        except Exception as exc:
            self._defer_reconnect(str(exc))
            raise
        finally:
            if new_driver is not None:
                self._close_driver(new_driver, send_zero=False)
            with self._lock:
                self._reconnecting = False

    @staticmethod
    def _robot_ip_reachable() -> bool:
        try:
            result = subprocess.run(
                ["ping", "-c", "1", "-W", "1000", ROBOT_IP],
                check=False,
                capture_output=True,
                timeout=ROBOT_REACHABILITY_TIMEOUT_S,
            )
            return result.returncode == 0
        except (OSError, subprocess.SubprocessError):
            return False

    def _defer_reconnect(self, error: str) -> None:
        with self._lock:
            self._reconnect_failures = min(self._reconnect_failures + 1, 6)
            delay = min(
                RECONNECT_MAX_DELAY_S,
                RECONNECT_COOLDOWN_S
                * (2 ** (self._reconnect_failures - 1)),
            )
            self._next_reconnect_at = time.monotonic() + delay
            self._connection_state = f"等待网络 · {delay:.0f} 秒后重试"
            self._last_error = error
            self._avoidance_enabled = None
            self._avoidance_api_control = False
            if not self._estopped:
                self._invalidate_arm_locked()
            self._estopped = True
        self._disable_tracking(send_zero=False)

    def _recover_camera_stream(self) -> None:
        """Restart only the video path; keep a healthy data channel intact."""
        self._last_camera_restart_at = time.monotonic()
        self._disable_tracking(send_zero=True)
        try:
            with self._lock:
                self._pause_camera_locked()
            time.sleep(0.15)
            self.start_camera()
            with self._lock:
                self._connection_state = "已连接 · 图传已重启"
                self._last_error = ""
        except Exception as exc:
            with self._camera_condition:
                self._camera_error = f"图传重启失败：{exc}"
                self._camera_condition.notify_all()

    @staticmethod
    def _transport_is_ready(
        driver: UnitreeWebRTCConnection | None,
    ) -> bool:
        if driver is None:
            return False
        try:
            connection = driver.conn
            datachannel = connection.datachannel
            return bool(
                connection.isConnected
                and datachannel.data_channel_opened
                and datachannel.channel.readyState == "open"
            )
        except Exception:
            return False

    @classmethod
    def _close_driver(
        cls,
        driver: UnitreeWebRTCConnection | None,
        *,
        send_zero: bool,
    ) -> None:
        if driver is None:
            return
        if send_zero and cls._transport_is_ready(driver):
            try:
                driver.stop_movement()
                driver.use_obstacle_avoidance_remote_commands(False)
            except Exception:
                pass
        try:
            driver.stop()
        except Exception:
            pass

    def _invalidate_arm_locked(self) -> None:
        """Cancel any in-flight arm and reject tokens issued before this point."""
        self._action_generation += 1
        self._arm_in_progress = False
        self._arm_token = secrets.token_urlsafe(24)

    def _send_current_motion(
        self,
        driver: UnitreeWebRTCConnection,
        twist: Twist,
    ) -> bool:
        """Serialize movement writes and reject stale nonzero commands."""
        is_nonzero = any(
            abs(value) > 1e-9
            for value in (
                twist.linear.x,
                twist.linear.y,
                twist.angular.z,
            )
        )
        with self._motion_lock:
            with self._lock:
                if self._driver is not driver:
                    return False
                if is_nonzero and (self._estopped or self._reconnecting):
                    return False
            if not driver.move(twist):
                raise RuntimeError("WebRTC 运动指令发送失败")
        return True

    def _send_current_stop(self, driver: UnitreeWebRTCConnection) -> None:
        """Serialize one bounded zero command for the current connection."""
        with self._motion_lock:
            with self._lock:
                if self._driver is not driver:
                    return
            driver.stop_movement()

    def arm(self, arm_token: str | None = None) -> None:
        self._disable_tracking(send_zero=False)
        with self._lock:
            if (
                arm_token is None
                or not secrets.compare_digest(arm_token, self._arm_token)
            ):
                raise RuntimeError("解锁请求已失效，请刷新页面后重试")
            # A token is single-use even when a later driver operation fails.
            self._arm_token = secrets.token_urlsafe(24)
            driver = self._require_driver()
            self._action_generation += 1
            generation = self._action_generation
            self._arm_in_progress = True
        try:
            self._send_current_stop(driver)
            self._enable_avoidance(driver)
            driver.balance_stand()
            time.sleep(0.5)
            with self._lock:
                if (
                    generation != self._action_generation
                    or self._driver is not driver
                ):
                    raise RuntimeError("解锁已被急停或连接变化取消")
            driver.use_obstacle_avoidance_remote_commands(True)
            with self._lock:
                if (
                    generation != self._action_generation
                    or self._driver is not driver
                ):
                    driver.use_obstacle_avoidance_remote_commands(False)
                    raise RuntimeError("解锁已被急停或连接变化取消")
                self._avoidance_api_control = True
                self._estopped = False
        finally:
            with self._lock:
                if generation == self._action_generation:
                    self._arm_in_progress = False

    def estop(self) -> None:
        with self._lock:
            self._invalidate_arm_locked()
            self._estopped = True
            self._avoidance_api_control = False
            driver = self._driver
        self._disable_tracking(send_zero=False)
        if driver is not None:
            self._send_current_stop(driver)
            driver.use_obstacle_avoidance_remote_commands(False)
            with self._lock:
                self._avoidance_api_control = False

    def stand(self) -> None:
        self._disable_tracking(send_zero=False)
        with self._lock:
            driver = self._require_driver()
            self._invalidate_arm_locked()
            self._estopped = True
            self._avoidance_api_control = False
        self._send_current_stop(driver)
        driver.standup()
        time.sleep(3)
        driver.balance_stand()
        time.sleep(0.5)
        self._enable_avoidance(driver)
        driver.use_obstacle_avoidance_remote_commands(False)
        with self._lock:
            self._avoidance_api_control = False

    def lie_down(self) -> None:
        self._disable_tracking(send_zero=False)
        with self._lock:
            driver = self._require_driver()
            self._invalidate_arm_locked()
            self._estopped = True
            self._avoidance_api_control = False
        self._send_current_stop(driver)
        driver.use_obstacle_avoidance_remote_commands(False)
        driver.liedown()

    def drive(self, x: float, y: float, yaw: float) -> None:
        self._disable_tracking(send_zero=False)
        values = (float(x), float(y), float(yaw))
        if not all(math.isfinite(value) for value in values):
            raise ValueError("运动指令必须是有限数值")
        with self._lock:
            driver = self._require_driver()
            if self._estopped:
                return
            x = max(-MAX_LINEAR_MPS, min(MAX_LINEAR_MPS, values[0]))
            y = max(-MAX_LINEAR_MPS, min(MAX_LINEAR_MPS, values[1]))
            yaw = max(-MAX_ANGULAR_RPS, min(MAX_ANGULAR_RPS, values[2]))
        self._send_current_motion(
            driver,
            Twist(
                linear=Vector3(x, y, 0),
                angular=Vector3(0, 0, yaw),
            )
        )

    def stop_motion(self, *, disable_tracking: bool = True) -> None:
        if disable_tracking:
            self._disable_tracking(send_zero=False)
        with self._lock:
            driver = self._driver
        if driver is not None:
            self._send_current_stop(driver)

    def enable_tracking(
        self,
        mode: str = "safe",
        *,
        confirm_no_avoidance: bool = False,
    ) -> dict[str, Any]:
        """Follow the currently visible AprilTag with bounded visual servoing."""
        if mode not in {"safe", "precision"}:
            raise ValueError("未知跟随模式")
        if mode == "precision" and not confirm_no_avoidance:
            raise ValueError("精细跟随需要确认关闭避障")
        with self._lock:
            driver = self._require_driver()
            if self._estopped:
                raise RuntimeError("请先解锁移动，再开启 AprilTag 跟随")
        self.start_camera()
        deadline = time.monotonic() + 2.0
        detection = None
        while detection is None and time.monotonic() < deadline:
            with self._camera_condition:
                detection = next(
                    (
                        item
                        for item in self._apriltag_detections
                        if item.get("pose_valid")
                        and item.get("camera_position_m") is not None
                    ),
                    None,
                )
            if detection is None:
                time.sleep(0.05)
        if detection is None:
            raise RuntimeError("画面中没有可用的 AprilTag 位姿")
        self._disable_tracking(send_zero=True)
        precision_entered = False
        if mode == "precision":
            self._enter_precision_mode(driver)
            precision_entered = True
        try:
            with self._lock:
                if self._estopped:
                    raise RuntimeError("控制器已急停")
                self._tracking_enabled = True
                self._tracking_mode = mode
                self._tracking_tag_id = int(detection["id"])
                self._tracking_state = (
                    "精细跟随 · 无避障 · 30秒"
                    if mode == "precision"
                    else "安全跟随中"
                )
                self._tracking_position_ema = None
                self._tracking_facing_ema_deg = None
                self._tracking_facing_aligned = False
                self._tracking_position_stable_cycles = 0
                self._precision_started_at = (
                    time.monotonic() if mode == "precision" else 0.0
                )
                self._precision_pulse_until = 0.0
                self._precision_next_pulse_at = 0.0
                self._precision_pulse_command = (0.0, 0.0, 0.0)
                self._tracking_generation += 1
                generation = self._tracking_generation
                stop_event = threading.Event()
                self._tracking_stop = stop_event
                self._tracking_thread = threading.Thread(
                    target=self._tracking_loop,
                    args=(generation, stop_event),
                    name="go2-apriltag-tracking",
                    daemon=True,
                )
                self._tracking_thread.start()
        except Exception:
            if precision_entered:
                self._restore_safe_motion_path(driver)
            raise
        return self.status()

    def disable_tracking(self) -> dict[str, Any]:
        """Stop AprilTag following and emit a zero velocity command."""
        self._disable_tracking(send_zero=True)
        self._stop_camera_if_unused()
        return self.status()

    def manual_deadman_stop(self) -> None:
        """Stop stale manual control without interrupting active visual tracking."""
        with self._lock:
            tracking_enabled = self._tracking_enabled
        if not tracking_enabled:
            self.stop_motion(disable_tracking=False)

    def _disable_tracking(self, *, send_zero: bool) -> None:
        with self._lock:
            was_enabled = self._tracking_enabled
            tracking_mode = self._tracking_mode
            driver = self._driver
            self._tracking_generation += 1
            self._tracking_enabled = False
            self._tracking_mode = "safe"
            self._tracking_tag_id = None
            self._tracking_state = "关闭"
            self._tracking_position_ema = None
            self._tracking_facing_ema_deg = None
            self._tracking_facing_aligned = False
            self._tracking_position_stable_cycles = 0
            self._precision_started_at = 0.0
            self._precision_pulse_until = 0.0
            self._precision_next_pulse_at = 0.0
            self._precision_pulse_command = (0.0, 0.0, 0.0)
            self._tracking_stop.set()
            thread, self._tracking_thread = self._tracking_thread, None
        if (
            thread is not None
            and thread is not threading.current_thread()
            and was_enabled
        ):
            thread.join(timeout=0.5)
        if tracking_mode == "precision" and driver is not None:
            self._publish_precision_motion(driver, 0.0, 0.0, 0.0)
            self._restore_safe_motion_path(driver)
        elif send_zero and driver is not None:
            self._send_current_stop(driver)

    def _tracking_loop(
        self,
        generation: int,
        stop_event: threading.Event,
    ) -> None:
        last_detection: dict[str, Any] | None = None
        last_detection_at = 0.0
        while not stop_event.wait(TRACKING_CONTROL_PERIOD_S):
            with self._lock:
                if (
                    generation != self._tracking_generation
                    or not self._tracking_enabled
                    or self._driver is None
                    or self._estopped
                ):
                    return
                tag_id = self._tracking_tag_id
                tracking_mode = self._tracking_mode
                precision_started_at = self._precision_started_at
            if (
                tracking_mode == "precision"
                and time.monotonic() - precision_started_at
                >= PRECISION_TRACKING_TIMEOUT_S
            ):
                self._disable_tracking(send_zero=True)
                self._stop_camera_if_unused()
                return
            with self._camera_condition:
                updated_at = self._apriltag_updated_at
                detection = next(
                    (
                        item
                        for item in self._apriltag_detections
                        if item.get("id") == tag_id and item.get("pose_valid")
                    ),
                    None,
                )
            now = time.time()
            if detection is not None:
                last_detection = detection
                last_detection_at = updated_at
            elif (
                last_detection is not None
                and now - last_detection_at <= TRACKING_TAG_HOLD_S
            ):
                detection = last_detection
            stale = now - last_detection_at > TRACKING_FRAME_TIMEOUT_S
            if stale or detection is None:
                self._reset_precision_pulse()
                self._tracking_move(
                    0.0,
                    0.0,
                    0.0,
                    "等待标签 · 已停车",
                    generation,
                    stop_event,
                )
                continue
            position = detection.get("camera_position_m")
            if not isinstance(position, dict):
                self._tracking_move(
                    0.0,
                    0.0,
                    0.0,
                    "位姿无效 · 已停车",
                    generation,
                    stop_event,
                )
                continue
            try:
                x = float(position["x"])
                z = float(position["z"])
            except (KeyError, TypeError, ValueError):
                self._reset_precision_pulse()
                self._tracking_move(
                    0.0,
                    0.0,
                    0.0,
                    "位姿无效 · 已停车",
                    generation,
                    stop_event,
                )
                continue
            if tracking_mode == "precision":
                desired = self._precision_tracking_command(x, z)
                linear, lateral, yaw = self._precision_pulsed_command(desired)
                tracking_phase = "precision"
            else:
                with self._lock:
                    if self._tracking_position_ema is None:
                        self._tracking_position_ema = (x, z)
                    else:
                        previous_x, previous_z = self._tracking_position_ema
                        self._tracking_position_ema = (
                            0.50 * previous_x + 0.50 * x,
                            0.50 * previous_z + 0.50 * z,
                        )
                    x, z = self._tracking_position_ema
                facing_yaw_deg = detection.get("facing_yaw_deg")
                try:
                    facing_yaw_deg = float(facing_yaw_deg)
                except (TypeError, ValueError):
                    facing_yaw_deg = None
                if facing_yaw_deg is not None:
                    with self._lock:
                        if self._tracking_facing_ema_deg is None:
                            self._tracking_facing_ema_deg = facing_yaw_deg
                        else:
                            update = max(
                                -TRACKING_FACING_MAX_UPDATE_DEG,
                                min(
                                    TRACKING_FACING_MAX_UPDATE_DEG,
                                    facing_yaw_deg
                                    - self._tracking_facing_ema_deg,
                                ),
                            )
                            self._tracking_facing_ema_deg = (
                                self._tracking_facing_ema_deg + 0.30 * update
                            )
                        facing_yaw_deg = self._tracking_facing_ema_deg
                        if (
                            self._tracking_facing_aligned
                            and abs(facing_yaw_deg)
                            >= TRACKING_FACING_REENGAGE_DEG
                        ):
                            self._tracking_facing_aligned = False
                position_ready = self._tracking_position_ready(x, z)
                with self._lock:
                    if position_ready:
                        self._tracking_position_stable_cycles += 1
                    else:
                        self._tracking_position_stable_cycles = 0
                    position_stable = (
                        self._tracking_position_stable_cycles
                        >= TRACKING_POSITION_STABLE_CYCLES
                    )
                    facing_aligned = self._tracking_facing_aligned
                if not position_ready:
                    tracking_phase = "position"
                    linear, lateral, yaw = self._tracking_command(x, z, 0.0)
                elif not facing_aligned and not position_stable:
                    tracking_phase = "position_settle"
                    linear, lateral, yaw = 0.0, 0.0, 0.0
                elif not facing_aligned and facing_yaw_deg is None:
                    tracking_phase = "facing_wait"
                    linear, lateral, yaw = 0.0, 0.0, 0.0
                elif (
                    not facing_aligned
                    and abs(facing_yaw_deg)
                    > TRACKING_FACING_TOLERANCE_DEG
                ):
                    tracking_phase = "facing"
                    linear, lateral, yaw = self._tracking_command(
                        x,
                        z,
                        facing_yaw_deg,
                    )
                else:
                    with self._lock:
                        if facing_yaw_deg is not None:
                            self._tracking_facing_aligned = True
                    tracking_phase = "position_trim"
                    linear, lateral, yaw = self._tracking_command(x, z, 0.0)
            state = self._tracking_motion_label(linear, lateral, yaw)
            if tracking_mode == "precision":
                state = state.replace("跟随中", "精细跟随 · 无避障", 1)
            elif tracking_phase == "position":
                state = state.replace("跟随中", "跟随中 · 先调整位置", 1)
            elif tracking_phase == "position_settle":
                state = "跟随中 · 位置稳定 · 准备转向"
            elif tracking_phase == "facing_wait":
                state = "跟随中 · 等待正对角 · 已停车"
            elif tracking_phase == "facing":
                state = state.replace("跟随中", "跟随中 · 最后转正", 1)
            elif tracking_phase == "position_trim":
                state = state.replace("跟随中", "跟随中 · 已转正", 1)
            self._tracking_move(
                linear,
                lateral,
                yaw,
                state,
                generation,
                stop_event,
            )

    def _tracking_move(
        self,
        linear: float,
        lateral: float,
        yaw: float,
        state: str,
        generation: int,
        stop_event: threading.Event,
    ) -> None:
        with self._lock:
            if (
                generation != self._tracking_generation
                or stop_event is not self._tracking_stop
                or not self._tracking_enabled
                or self._driver is None
                or self._estopped
            ):
                return
            self._tracking_state = state
            driver = self._driver
            tracking_mode = self._tracking_mode
        try:
            if tracking_mode == "precision":
                self._publish_precision_motion(
                    driver,
                    linear,
                    lateral,
                    yaw,
                )
            else:
                self._send_current_motion(
                    driver,
                    Twist(
                        linear=Vector3(linear, lateral, 0),
                        angular=Vector3(0, 0, yaw),
                    ),
                )
        except Exception as exc:
            with self._lock:
                if generation != self._tracking_generation:
                    return
                self._invalidate_arm_locked()
                self._estopped = True
                self._tracking_state = "跟随指令失败 · 已急停"
                self._last_error = str(exc)
                stop_event.set()

    @staticmethod
    def _tracking_position_ready(tag_x_m: float, tag_z_m: float) -> bool:
        """Return whether the tag is inside the safe-follow position band."""
        return (
            math.isfinite(tag_x_m)
            and math.isfinite(tag_z_m)
            and abs(tag_x_m) <= SAFE_LATERAL_DEADBAND_M
            and TRACKING_TARGET_DISTANCE_M - 0.08
            <= tag_z_m
            <= TRACKING_TARGET_DISTANCE_M + 0.10
        )

    @staticmethod
    def _tracking_command(
        tag_x_m: float,
        tag_z_m: float,
        facing_yaw_deg: float | None = None,
    ) -> tuple[float, float, float]:
        """Convert a camera-frame tag position into a bounded body command."""
        if (
            not math.isfinite(tag_x_m)
            or not math.isfinite(tag_z_m)
            or tag_z_m <= 0.05
        ):
            return 0.0, 0.0, 0.0
        bearing = math.atan2(tag_x_m, tag_z_m)
        if (
            facing_yaw_deg is not None
            and math.isfinite(facing_yaw_deg)
            and abs(facing_yaw_deg) > TRACKING_FACING_TOLERANCE_DEG
        ):
            raw_yaw = 1.2 * math.radians(facing_yaw_deg)
            yaw = math.copysign(
                max(TRACKING_MIN_ANGULAR_RPS, abs(raw_yaw)),
                raw_yaw,
            )
            yaw = max(
                -TRACKING_MAX_ANGULAR_RPS,
                min(TRACKING_MAX_ANGULAR_RPS, yaw),
            )
            return 0.0, 0.0, yaw

        raw_lateral = max(
            -TRACKING_MAX_LATERAL_MPS,
            min(TRACKING_MAX_LATERAL_MPS, -0.9 * tag_x_m),
        )
        if abs(tag_x_m) <= SAFE_LATERAL_DEADBAND_M:
            lateral = 0.0
        else:
            lateral = math.copysign(
                max(SAFE_MIN_LATERAL_MPS, abs(raw_lateral)),
                raw_lateral,
            )

        if facing_yaw_deg is None and abs(bearing) > math.radians(25):
            yaw = max(
                -TRACKING_MAX_ANGULAR_RPS,
                min(TRACKING_MAX_ANGULAR_RPS, -0.8 * bearing),
            )
        else:
            yaw = 0.0

        distance_error = tag_z_m - TRACKING_TARGET_DISTANCE_M
        if distance_error > 0.10:
            linear = max(
                SAFE_MIN_FORWARD_MPS,
                min(TRACKING_MAX_LINEAR_MPS, 0.8 * distance_error),
            )
        elif distance_error < -0.08:
            linear = min(
                -SAFE_MIN_REVERSE_MPS,
                max(-TRACKING_MAX_REVERSE_MPS, distance_error),
            )
        else:
            linear = 0.0
        if abs(bearing) > math.radians(30):
            linear = 0.0
        return linear, lateral, yaw

    @staticmethod
    def _precision_tracking_command(
        tag_x_m: float,
        tag_z_m: float,
    ) -> tuple[float, float, float]:
        """Return one-axis-at-a-time commands for precision pulse tracking."""
        if (
            not math.isfinite(tag_x_m)
            or not math.isfinite(tag_z_m)
            or tag_z_m <= 0.05
        ):
            return 0.0, 0.0, 0.0
        if abs(tag_x_m) > 0.03:
            lateral = -math.copysign(PRECISION_LATERAL_MPS, tag_x_m)
            return 0.0, lateral, 0.0
        if tag_z_m > TRACKING_TARGET_DISTANCE_M + 0.10:
            return PRECISION_LINEAR_MPS, 0.0, 0.0
        if tag_z_m < TRACKING_TARGET_DISTANCE_M - 0.08:
            return -PRECISION_LINEAR_MPS, 0.0, 0.0
        return 0.0, 0.0, 0.0

    def _precision_pulsed_command(
        self,
        desired: tuple[float, float, float],
    ) -> tuple[float, float, float]:
        now = time.monotonic()
        with self._lock:
            if now < self._precision_pulse_until:
                return self._precision_pulse_command
            if now < self._precision_next_pulse_at:
                return 0.0, 0.0, 0.0
            if desired == (0.0, 0.0, 0.0):
                self._precision_pulse_command = desired
                return desired
            self._precision_pulse_command = desired
            self._precision_pulse_until = now + PRECISION_PULSE_S
            self._precision_next_pulse_at = (
                self._precision_pulse_until + PRECISION_SETTLE_S
            )
            return desired

    def _reset_precision_pulse(self) -> None:
        with self._lock:
            self._precision_pulse_until = 0.0
            self._precision_next_pulse_at = 0.0
            self._precision_pulse_command = (0.0, 0.0, 0.0)

    def _enter_precision_mode(self, driver: UnitreeWebRTCConnection) -> None:
        """Enter StaticWalk and bypass onboard avoidance for bounded pulses."""
        self._send_current_stop(driver)
        driver.use_obstacle_avoidance_remote_commands(False)
        self._avoidance_api_control = False
        try:
            driver.publish_request(
                RTC_TOPIC["SPORT_MOD"],
                {"api_id": SPORT_CMD_MCF["StaticWalk"]},
            )
        except Exception:
            self._restore_safe_motion_path(driver)
            raise

    def _restore_safe_motion_path(
        self,
        driver: UnitreeWebRTCConnection,
    ) -> None:
        """Stop direct sport motion, restore FreeWalk and avoidance takeover."""
        try:
            self._publish_precision_motion(driver, 0.0, 0.0, 0.0)
            driver.publish_request(
                RTC_TOPIC["SPORT_MOD"],
                {"api_id": SPORT_CMD_MCF["FreeWalk"]},
            )
            self._enable_avoidance(driver)
            with self._lock:
                should_resume = not self._estopped and self._driver is driver
            if should_resume:
                driver.use_obstacle_avoidance_remote_commands(True)
                with self._lock:
                    self._avoidance_api_control = True
        except Exception as exc:
            with self._lock:
                self._invalidate_arm_locked()
                self._estopped = True
                self._avoidance_api_control = False
                self._last_error = f"恢复安全运动链路失败：{exc}"

    def _publish_precision_motion(
        self,
        driver: UnitreeWebRTCConnection,
        x: float,
        y: float,
        yaw: float,
    ) -> None:
        x = max(-PRECISION_LINEAR_MPS, min(PRECISION_LINEAR_MPS, float(x)))
        y = max(-PRECISION_LATERAL_MPS, min(PRECISION_LATERAL_MPS, float(y)))
        yaw = max(-0.30, min(0.30, float(yaw)))
        is_nonzero = any(abs(value) > 1e-9 for value in (x, y, yaw))
        with self._lock:
            self._precision_move_id += 1
            move_id = self._precision_move_id

        async def publish() -> None:
            driver.conn.datachannel.pub_sub.publish_without_callback(
                RTC_TOPIC["SPORT_MOD"],
                data={
                    "header": {
                        "identity": {
                            "id": move_id,
                            "api_id": SPORT_CMD_MCF["Move"],
                        }
                    },
                    "parameter": json.dumps({"x": x, "y": y, "z": yaw}),
                },
                msg_type=DATA_CHANNEL_TYPE["REQUEST"],
            )

        with self._motion_lock:
            with self._lock:
                if self._driver is not driver:
                    return
                if is_nonzero and (self._estopped or self._reconnecting):
                    return
            future = asyncio.run_coroutine_threadsafe(publish(), driver.loop)
            future.result(timeout=1.0)

    @staticmethod
    def _tracking_motion_label(
        linear: float,
        lateral: float,
        yaw: float,
    ) -> str:
        motions = []
        if linear > 0:
            motions.append("前进")
        elif linear < 0:
            motions.append("后退")
        if lateral > 0:
            motions.append("左横移")
        elif lateral < 0:
            motions.append("右横移")
        if yaw > 0:
            motions.append("左转")
        elif yaw < 0:
            motions.append("右转")
        return "跟随中 · " + (" + ".join(motions) if motions else "保持")

    def start_camera(self) -> None:
        """Start receiving the Go2 front-camera stream."""
        with self._lock:
            driver = self._require_driver()
            if self._camera_subscription is not None:
                if not self._camera_video_enabled:
                    driver.loop.call_soon_threadsafe(
                        driver.conn.video.switchVideoChannel,
                        True,
                    )
                    self._camera_video_enabled = True
                    with self._camera_condition:
                        self._camera_last_frame_at = 0.0
                        self._camera_error = ""
                return
            with self._camera_condition:
                self._camera_jpeg = None
                self._camera_sequence = 0
                self._camera_last_frame_at = 0.0
                self._camera_error = ""
                self._apriltag_detections = []
                self._apriltag_updated_at = 0.0
            with self._camera_input_condition:
                self._camera_worker_stop = False
                self._camera_pending_frame = None
            self._camera_worker = threading.Thread(
                target=self._camera_processing_loop,
                name="go2-camera-processing",
                daemon=True,
            )
            self._camera_worker.start()
            stream = driver.raw_video_stream()
            self._camera_subscription = stream.subscribe(
                on_next=self._on_camera_frame,
                on_error=self._on_camera_error,
            )
            self._camera_driver = driver
            self._camera_video_enabled = True

    def open_camera_viewer(self) -> None:
        """Register one HTTP camera consumer and start video if necessary."""
        with self._lock:
            self._camera_viewers += 1
        try:
            self.start_camera()
        except Exception:
            self.close_camera_viewer()
            raise

    def close_camera_viewer(self) -> None:
        """Release one HTTP camera consumer and stop unused video traffic."""
        with self._lock:
            if self._camera_viewers <= 0:
                return
            self._camera_viewers -= 1
        self._stop_camera_if_unused()

    def _stop_camera_if_unused(self) -> None:
        """Pause robot video traffic when neither UI nor tracking needs it."""
        with self._lock:
            if self._camera_viewers or self._tracking_enabled:
                return
            self._pause_camera_locked()

    def _pause_camera_locked(self) -> None:
        """Pause video traffic while preserving the connection's one-shot track."""
        driver = self._camera_driver
        if driver is not None and self._camera_video_enabled:
            driver.loop.call_soon_threadsafe(
                driver.conn.video.switchVideoChannel,
                False,
            )
        self._camera_video_enabled = False
        with self._camera_condition:
            self._camera_jpeg = None
            self._camera_sequence += 1
            self._camera_last_frame_at = 0.0
            self._camera_error = ""
            self._apriltag_detections = []
            self._apriltag_updated_at = 0.0
            self._camera_condition.notify_all()

    def wait_for_camera_frame(
        self,
        after_sequence: int,
        timeout: float = 3.0,
    ) -> tuple[bytes | None, int, str]:
        """Wait for a JPEG newer than ``after_sequence``."""
        deadline = time.monotonic() + timeout
        with self._camera_condition:
            while (
                (self._camera_jpeg is None or self._camera_sequence <= after_sequence)
                and not self._camera_error
                and self._driver is not None
            ):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                self._camera_condition.wait(remaining)
            return self._camera_jpeg, self._camera_sequence, self._camera_error

    def apriltag_status(self) -> dict[str, Any]:
        """Return the latest AprilTag detections from the camera stream."""
        with self._camera_condition:
            return {
                "family": APRILTAG_FAMILY,
                "tag_size_m": self._apriltag_size_m,
                "detected": bool(self._apriltag_detections),
                "tags": list(self._apriltag_detections),
                "updated_at": self._apriltag_updated_at,
                "camera_active": self._camera_video_enabled,
            }

    def set_apriltag_size(self, tag_size_m: float) -> dict[str, Any]:
        """Set the physical black-square edge length used for pose estimation."""
        if not 0.02 <= tag_size_m <= 2.0:
            raise ValueError("AprilTag size must be between 0.02 and 2.0 meters")
        with self._camera_condition:
            self._apriltag_size_m = float(tag_size_m)
        return self.apriltag_status()

    def _on_camera_frame(self, frame: Any) -> None:
        if not self._camera_video_enabled:
            return
        now = time.monotonic()
        if now - self._camera_last_frame_at < 1 / CAMERA_FPS:
            return
        self._camera_last_frame_at = now
        pixels = frame.data if hasattr(frame, "data") else frame
        with self._camera_input_condition:
            self._camera_pending_frame = pixels
            self._camera_input_condition.notify()

    def _camera_processing_loop(self) -> None:
        while True:
            with self._camera_input_condition:
                while (
                    self._camera_pending_frame is None
                    and not self._camera_worker_stop
                ):
                    self._camera_input_condition.wait()
                if self._camera_worker_stop:
                    return
                pixels = self._camera_pending_frame
                self._camera_pending_frame = None
            if pixels is not None:
                self._process_camera_frame(pixels)

    def _process_camera_frame(self, pixels: np.ndarray) -> None:
        try:
            overlay = np.ascontiguousarray(pixels.copy())
            detections = self._detect_apriltags(overlay)
            image = PILImage.fromarray(overlay)
            if image.width > CAMERA_MAX_WIDTH:
                height = round(image.height * CAMERA_MAX_WIDTH / image.width)
                image = image.resize(
                    (CAMERA_MAX_WIDTH, height),
                    PILImage.Resampling.BILINEAR,
                )
            output = BytesIO()
            image.save(output, format="JPEG", quality=CAMERA_JPEG_QUALITY)
            jpeg = output.getvalue()
        except Exception as exc:
            self._on_camera_error(exc)
            return
        with self._camera_condition:
            self._camera_jpeg = jpeg
            self._camera_sequence += 1
            self._camera_error = ""
            self._apriltag_detections = detections
            self._apriltag_updated_at = time.time()
            self._camera_condition.notify_all()

    def _detect_apriltags(self, rgb: np.ndarray) -> list[dict[str, Any]]:
        gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        corners, ids, _ = self._apriltag_detector.detectMarkers(gray)
        if ids is None:
            return []

        height, width = gray.shape
        scale_x = width / CAMERA_INFO.width
        scale_y = height / CAMERA_INFO.height
        camera_matrix = CAMERA_MATRIX.copy()
        camera_matrix[0, 0] *= scale_x
        camera_matrix[0, 2] *= scale_x
        camera_matrix[1, 1] *= scale_y
        camera_matrix[1, 2] *= scale_y
        with self._camera_condition:
            tag_size_m = self._apriltag_size_m
        half_size = tag_size_m / 2
        object_points = np.array(
            [
                [-half_size, half_size, 0.0],
                [half_size, half_size, 0.0],
                [half_size, -half_size, 0.0],
                [-half_size, -half_size, 0.0],
            ],
            dtype=np.float64,
        )

        detections: list[dict[str, Any]] = []
        for marker_corners, marker_id in zip(corners, ids.flatten(), strict=True):
            points = marker_corners.reshape(4, 2).astype(np.float64)
            center = points.mean(axis=0)
            normalized_corners = cv2.fisheye.undistortPoints(
                points.reshape(-1, 1, 2),
                camera_matrix,
                CAMERA_DISTORTION,
            ).reshape(4, 2)
            pose_ok, rotation_vector, translation_vector = cv2.solvePnP(
                object_points,
                normalized_corners,
                np.eye(3, dtype=np.float64),
                np.zeros((4, 1), dtype=np.float64),
                flags=cv2.SOLVEPNP_IPPE_SQUARE,
            )
            detection: dict[str, Any] = {
                "id": int(marker_id),
                "center_px": {
                    "x": round(float(center[0]), 2),
                    "y": round(float(center[1]), 2),
                },
                "corners_px": [
                    {"x": round(float(point[0]), 2), "y": round(float(point[1]), 2)}
                    for point in points
                ],
                "pose_valid": bool(pose_ok),
            }
            if pose_ok:
                translation = translation_vector.reshape(3)
                rotation = rotation_vector.reshape(3)
                rotation_matrix, _ = cv2.Rodrigues(rotation_vector)
                roll, pitch, yaw = self._rotation_matrix_to_rpy(rotation_matrix)
                tag_normal = rotation_matrix[:, 2].astype(float)
                if tag_normal[2] > 0:
                    tag_normal = -tag_normal
                facing_yaw_deg = math.degrees(
                    math.atan2(float(tag_normal[0]), -float(tag_normal[2]))
                )
                bearing_deg = math.degrees(
                    math.atan2(float(translation[0]), float(translation[2]))
                )
                detection.update(
                    {
                        "camera_position_m": {
                            "x": round(float(translation[0]), 4),
                            "y": round(float(translation[1]), 4),
                            "z": round(float(translation[2]), 4),
                        },
                        "distance_m": round(float(np.linalg.norm(translation)), 4),
                        "rotation_vector": [
                            round(float(value), 5) for value in rotation
                        ],
                        "rpy_deg": {
                            "roll": round(math.degrees(roll), 2),
                            "pitch": round(math.degrees(pitch), 2),
                            "yaw": round(math.degrees(yaw), 2),
                        },
                        "bearing_deg": round(bearing_deg, 2),
                        "facing_yaw_deg": round(facing_yaw_deg, 2),
                    }
                )
            detections.append(detection)

            polygon = np.round(points).astype(np.int32)
            cv2.polylines(rgb, [polygon], True, (55, 230, 135), 3)
            center_px = tuple(np.round(center).astype(int))
            cv2.circle(rgb, center_px, 5, (255, 200, 87), -1)
            label = f"AprilTag {int(marker_id)}"
            if pose_ok:
                label += (
                    f"  {detection['distance_m']:.2f}m"
                    f"  face {detection['facing_yaw_deg']:+.1f}deg"
                )
            label_origin = (int(points[0, 0]), max(24, int(points[0, 1]) - 12))
            cv2.putText(
                rgb,
                label,
                label_origin,
                cv2.FONT_HERSHEY_SIMPLEX,
                0.7,
                (55, 230, 135),
                2,
                cv2.LINE_AA,
            )
        return detections

    @staticmethod
    def _rotation_matrix_to_rpy(
        rotation_matrix: np.ndarray,
    ) -> tuple[float, float, float]:
        horizontal = math.hypot(
            float(rotation_matrix[0, 0]),
            float(rotation_matrix[1, 0]),
        )
        singular = horizontal < 1e-6
        if not singular:
            roll = math.atan2(
                float(rotation_matrix[2, 1]),
                float(rotation_matrix[2, 2]),
            )
            pitch = math.atan2(-float(rotation_matrix[2, 0]), horizontal)
            yaw = math.atan2(
                float(rotation_matrix[1, 0]),
                float(rotation_matrix[0, 0]),
            )
        else:
            roll = math.atan2(
                -float(rotation_matrix[1, 2]),
                float(rotation_matrix[1, 1]),
            )
            pitch = math.atan2(-float(rotation_matrix[2, 0]), horizontal)
            yaw = 0.0
        return roll, pitch, yaw

    def _on_camera_error(self, error: Exception) -> None:
        with self._camera_condition:
            self._camera_error = str(error)
            self._camera_condition.notify_all()

    def _stop_camera_locked(self) -> None:
        subscription, self._camera_subscription = self._camera_subscription, None
        camera_driver, self._camera_driver = self._camera_driver, None
        self._camera_video_enabled = False
        if subscription is not None:
            try:
                subscription.dispose()
            except Exception:
                pass
        if camera_driver is not None:
            # raw_video_stream() is memoized by DimOS, but disposing its
            # observable permanently sets the internal stop event and removes
            # its track callback. Reusing that cached observable after the UI
            # closes and reopens video produces no frames.
            try:
                UnitreeWebRTCConnection.raw_video_stream.invalidate_cache(
                    camera_driver
                )
            except Exception:
                pass
        with self._camera_input_condition:
            self._camera_worker_stop = True
            self._camera_pending_frame = None
            self._camera_input_condition.notify_all()
        worker, self._camera_worker = self._camera_worker, None
        if worker is not None and worker is not threading.current_thread():
            worker.join(timeout=2.0)
        with self._camera_condition:
            self._camera_jpeg = None
            self._camera_sequence += 1
            self._camera_error = ""
            self._apriltag_detections = []
            self._apriltag_updated_at = 0.0
            self._camera_condition.notify_all()

    def probe_audio(self) -> Any:
        """Query the robot audio hub without starting playback."""
        with self._lock:
            driver = self._require_driver()
            hub = WebRTCAudioHub(driver.conn)
            future = asyncio.run_coroutine_threadsafe(hub.get_audio_list(), driver.loop)
            return future.result(timeout=8)

    def upload_test_audio(self) -> dict[str, Any]:
        """Upload the generated voice test, then return the refreshed audio list."""
        with self._lock:
            driver = self._require_driver()
            if not AUDIO_TEST_PATH.is_file():
                raise RuntimeError(f"Missing test audio: {AUDIO_TEST_PATH}")
            hub = WebRTCAudioHub(driver.conn)
            upload = asyncio.run_coroutine_threadsafe(
                hub.upload_audio_file(str(AUDIO_TEST_PATH)),
                driver.loop,
            ).result(timeout=30)
            audio_list = asyncio.run_coroutine_threadsafe(
                hub.get_audio_list(),
                driver.loop,
            ).result(timeout=8)
            return {"upload": upload, "audio_list": audio_list}

    def play_test_audio(self) -> dict[str, Any]:
        """Find the uploaded voice test by name and play it once."""
        with self._lock:
            driver = self._require_driver()
            hub = WebRTCAudioHub(driver.conn)
            response = asyncio.run_coroutine_threadsafe(
                hub.get_audio_list(),
                driver.loop,
            ).result(timeout=8)
            payload = json.loads(response["data"]["data"])
            match = next(
                (
                    item
                    for item in payload.get("audio_list", [])
                    if item.get("CUSTOM_NAME") == AUDIO_TEST_PATH.stem
                ),
                None,
            )
            if match is None:
                raise RuntimeError("Uploaded voice test was not found on the robot")
            unique_id = str(match["UNIQUE_ID"])
            play_response = asyncio.run_coroutine_threadsafe(
                driver.conn.datachannel.pub_sub.publish_request_new(
                    "rt/api/audiohub/request",
                    {
                        "api_id": AUDIO_API["SELECT_START_PLAY"],
                        "parameter": json.dumps({"unique_id": unique_id}),
                    },
                ),
                driver.loop,
            ).result(timeout=8)
            mode_response = asyncio.run_coroutine_threadsafe(
                hub.get_play_mode(),
                driver.loop,
            ).result(timeout=8)
            return {
                "name": AUDIO_TEST_PATH.stem,
                "uuid": unique_id,
                "play_response": play_response,
                "mode_response": mode_response,
            }

    def play_builtin_audio(self) -> Any:
        """Request a short firmware-provided prompt to isolate file compatibility."""
        with self._lock:
            driver = self._require_driver()
            return asyncio.run_coroutine_threadsafe(
                driver.conn.datachannel.pub_sub.publish_request_new(
                    "rt/api/audiohub/request",
                    {
                        "api_id": AUDIO_API["PLAY_START_OBSTACLE_AVOIDANCE"],
                        "parameter": json.dumps({}),
                    },
                ),
                driver.loop,
            ).result(timeout=8)

    def get_volume(self) -> dict[str, Any]:
        """Read the robot speaker volume (0-10) through the VUI service."""
        with self._lock:
            driver = self._require_driver()
            response = asyncio.run_coroutine_threadsafe(
                driver.conn.datachannel.pub_sub.publish_request_new(
                    RTC_TOPIC["VUI"],
                    {"api_id": 1004},
                ),
                driver.loop,
            ).result(timeout=8)
            payload = json.loads(response["data"]["data"])
            return {"volume": int(payload["volume"]), "response": response}

    def set_volume(self, level: int) -> dict[str, Any]:
        """Set the robot speaker volume (0-10) through the VUI service."""
        if not 0 <= level <= 10:
            raise ValueError("Volume must be between 0 and 10")
        with self._lock:
            driver = self._require_driver()
            response = asyncio.run_coroutine_threadsafe(
                driver.conn.datachannel.pub_sub.publish_request_new(
                    RTC_TOPIC["VUI"],
                    {"api_id": 1003, "parameter": {"volume": level}},
                ),
                driver.loop,
            ).result(timeout=8)
            return {"volume": level, "response": response}

    def _require_driver(self) -> UnitreeWebRTCConnection:
        if self._driver is None:
            raise RuntimeError("Robot is not connected")
        return self._driver

    def _enable_avoidance(self, driver: UnitreeWebRTCConnection) -> None:
        """Enable avoidance and verify the state reported by the robot."""
        for _ in range(10):
            if driver.get_obstacle_avoidance():
                self._avoidance_enabled = True
                return
            driver.set_obstacle_avoidance(True)
            time.sleep(0.1)
        self._avoidance_enabled = driver.get_obstacle_avoidance()
        if not self._avoidance_enabled:
            raise RuntimeError("Robot did not enable obstacle avoidance")


controller = RobotController()


@asynccontextmanager
async def lifespan(_: FastAPI):
    controller.start_watchdog()
    yield
    controller.stop_watchdog()
    await asyncio.to_thread(controller.disconnect)


app = FastAPI(title="Go2 Local Control", lifespan=lifespan)


class ActionRequest(BaseModel):
    action: str
    arm_token: str | None = None


class AprilTagConfigRequest(BaseModel):
    tag_size_m: float


class AprilTagTrackingRequest(BaseModel):
    enabled: bool
    mode: str = "safe"
    confirm_no_avoidance: bool = False


class NavigationGoalRequest(BaseModel):
    forward: float = 0.0
    left: float = 0.0
    confirmed_safe: bool = False


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(
        STATIC_DIR / "index.html",
        headers={"Cache-Control": "no-store"},
    )


@app.get("/api/status")
async def status() -> dict[str, Any]:
    return await asyncio.to_thread(controller.status)


@app.post("/api/connect")
async def connect() -> dict[str, Any]:
    try:
        await asyncio.to_thread(controller.connect)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return await asyncio.to_thread(controller.status)


@app.post("/api/disconnect")
async def disconnect() -> dict[str, Any]:
    await asyncio.to_thread(_cancel_navigation_best_effort)
    await asyncio.to_thread(controller.disconnect)
    return await asyncio.to_thread(controller.status)


@app.post("/api/reconnect")
async def reconnect() -> dict[str, Any]:
    await asyncio.to_thread(_cancel_navigation_best_effort)
    try:
        return await asyncio.to_thread(controller.reconnect)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.post("/api/action")
async def action(request: ActionRequest) -> dict[str, Any]:
    actions = {
        "estop": controller.estop,
        "stand": controller.stand,
        "lie": controller.lie_down,
        "stop": controller.stop_motion,
    }
    if request.action == "arm":
        await asyncio.to_thread(_cancel_navigation_best_effort)
        try:
            await asyncio.to_thread(controller.arm, request.arm_token)
        except Exception as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return await asyncio.to_thread(controller.status)
    fn = actions.get(request.action)
    if fn is None:
        raise HTTPException(status_code=400, detail="Unknown action")
    try:
        await asyncio.to_thread(fn)
    except Exception as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    finally:
        if request.action in {"estop", "stand", "lie", "stop"}:
            await asyncio.to_thread(
                _cancel_navigation_best_effort,
                force=request.action == "estop",
            )
    return await asyncio.to_thread(controller.status)


@app.get("/api/navigation/status")
async def navigation_status() -> dict[str, Any]:
    try:
        result = await asyncio.to_thread(
            _navigation_request,
            "/api/navigation/status",
        )
        return {**result, **_navigation_launcher_status()}
    except RuntimeError as exc:
        launcher = _navigation_launcher_status()
        if launcher["starting"]:
            return {"ready": False, **launcher}
        if launcher["start_error"]:
            raise HTTPException(
                status_code=503,
                detail=launcher["start_error"],
            ) from exc
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.post("/api/navigation/start")
async def navigation_start() -> dict[str, Any]:
    local_status = await asyncio.to_thread(controller.status)
    if not local_status.get("connected"):
        raise HTTPException(status_code=409, detail="请先连接机器狗")
    if (
        local_status.get("armed")
        or local_status.get("arm_in_progress")
        or local_status.get("tracking_enabled")
    ):
        raise HTTPException(
            status_code=409,
            detail="请先急停并保持手动控制未解锁",
        )
    try:
        current = await asyncio.to_thread(
            _navigation_request,
            "/api/navigation/status",
            timeout=0.75,
        )
        return {"ok": True, "starting": False, **current}
    except RuntimeError:
        pass
    return await asyncio.to_thread(_begin_navigation_service_start)


@app.post("/api/navigation/goal")
async def navigation_goal(request: NavigationGoalRequest) -> dict[str, Any]:
    if not request.confirmed_safe:
        raise HTTPException(status_code=403, detail="请先确认现场安全")

    forward = float(request.forward)
    left = float(request.left)
    distance = math.hypot(forward, left)
    if (
        not math.isfinite(distance)
        or distance <= 0.0
        or distance > NAVIGATION_MAX_DISTANCE_M
    ):
        raise HTTPException(
            status_code=400,
            detail=f"移动距离必须大于 0 且不超过 {NAVIGATION_MAX_DISTANCE_M:.1f} 米",
        )

    local_status = await asyncio.to_thread(controller.status)
    if (
        local_status.get("armed")
        or local_status.get("arm_in_progress")
        or local_status.get("tracking_enabled")
    ):
        raise HTTPException(
            status_code=409,
            detail="请先停止手动控制或 AprilTag 跟随，并保持本地控制未解锁",
        )

    try:
        result = await asyncio.to_thread(
            _navigation_request,
            "/api/navigation/goal",
            method="POST",
            payload={
                "forward": forward,
                "left": left,
                "confirmed_safe": True,
            },
        )
        if result.get("ok"):
            _navigation_goal_active.set()
        return result
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.post("/api/navigation/cancel")
async def navigation_cancel() -> dict[str, Any]:
    try:
        result = await asyncio.to_thread(
            _navigation_request,
            "/api/navigation/cancel",
            method="POST",
            payload={},
        )
        _navigation_goal_active.clear()
        return result
    except RuntimeError as exc:
        _navigation_goal_active.clear()
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.get("/api/audio/probe")
async def audio_probe() -> dict[str, Any]:
    try:
        response = await asyncio.to_thread(controller.probe_audio)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"supported": True, "response": response}


@app.post("/api/audio/test/upload")
async def audio_test_upload() -> dict[str, Any]:
    try:
        return await asyncio.to_thread(controller.upload_test_audio)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.post("/api/audio/test/play")
async def audio_test_play() -> dict[str, Any]:
    try:
        return await asyncio.to_thread(controller.play_test_audio)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.post("/api/audio/test/builtin")
async def audio_test_builtin() -> dict[str, Any]:
    try:
        response = await asyncio.to_thread(controller.play_builtin_audio)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"response": response}


@app.get("/api/audio/volume")
async def audio_volume_get() -> dict[str, Any]:
    try:
        return await asyncio.to_thread(controller.get_volume)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.post("/api/audio/volume/{level}")
async def audio_volume_set(level: int) -> dict[str, Any]:
    try:
        return await asyncio.to_thread(controller.set_volume, level)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.get("/api/camera/snapshot")
async def camera_snapshot() -> Response:
    try:
        await asyncio.to_thread(controller.open_camera_viewer)
        try:
            jpeg, _, error = await asyncio.to_thread(
                controller.wait_for_camera_frame,
                -1,
                8.0,
            )
        finally:
            await asyncio.to_thread(controller.close_camera_viewer)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    if error:
        raise HTTPException(status_code=503, detail=error)
    if jpeg is None:
        raise HTTPException(status_code=504, detail="Camera did not produce a frame")
    return Response(
        content=jpeg,
        media_type="image/jpeg",
        headers={"Cache-Control": "no-store"},
    )


@app.get("/api/camera/stream")
async def camera_stream() -> StreamingResponse:
    try:
        await asyncio.to_thread(controller.open_camera_viewer)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    async def frames():
        sequence = -1
        try:
            while True:
                jpeg, next_sequence, error = await asyncio.to_thread(
                    controller.wait_for_camera_frame,
                    sequence,
                    3.0,
                )
                if error:
                    return
                if jpeg is None or next_sequence == sequence:
                    continue
                sequence = next_sequence
                yield (
                    b"--frame\r\n"
                    b"Content-Type: image/jpeg\r\n"
                    b"Cache-Control: no-store\r\n\r\n"
                    + jpeg
                    + b"\r\n"
                )
        finally:
            await asyncio.to_thread(controller.close_camera_viewer)

    return StreamingResponse(
        frames(),
        media_type="multipart/x-mixed-replace; boundary=frame",
        headers={"Cache-Control": "no-store"},
    )


@app.get("/api/apriltag/detections")
async def apriltag_detections() -> dict[str, Any]:
    return controller.apriltag_status()


@app.post("/api/apriltag/config")
async def apriltag_config(request: AprilTagConfigRequest) -> dict[str, Any]:
    try:
        return controller.set_apriltag_size(request.tag_size_m)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/apriltag/tracking")
async def apriltag_tracking(
    request: AprilTagTrackingRequest,
) -> dict[str, Any]:
    try:
        if request.enabled:
            await asyncio.to_thread(_cancel_navigation_best_effort)
            return await asyncio.to_thread(
                controller.enable_tracking,
                request.mode,
                confirm_no_avoidance=request.confirm_no_avoidance,
            )
        return await asyncio.to_thread(controller.disable_tracking)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.websocket("/ws/control")
async def control_socket(websocket: WebSocket) -> None:
    await websocket.accept()
    moving = False
    try:
        while True:
            try:
                message = await asyncio.wait_for(
                    websocket.receive_json(),
                    timeout=MANUAL_DEADMAN_TIMEOUT_S,
                )
            except TimeoutError:
                # Emit one stop when an active command expires. Repeating zero
                # commands forever used to congest the WebRTC loop while idle.
                if moving:
                    await asyncio.to_thread(controller.manual_deadman_stop)
                    moving = False
                continue
            if message.get("type") == "drive":
                x = float(message.get("x", 0))
                y = float(message.get("y", 0))
                yaw = float(message.get("yaw", 0))
                command_is_moving = any(abs(value) > 1e-6 for value in (x, y, yaw))
                if command_is_moving:
                    await asyncio.to_thread(controller.drive, x, y, yaw)
                    moving = True
                elif moving:
                    await asyncio.to_thread(controller.stop_motion)
                    moving = False
            elif message.get("type") == "stop":
                try:
                    await asyncio.to_thread(controller.stop_motion)
                finally:
                    await asyncio.to_thread(_cancel_navigation_best_effort)
                    moving = False
            elif message.get("type") == "estop":
                try:
                    await asyncio.to_thread(controller.estop)
                finally:
                    await asyncio.to_thread(_cancel_navigation_best_effort, force=True)
                    moving = False
    except WebSocketDisconnect:
        pass
    except (TypeError, ValueError):
        await websocket.close(code=1003, reason="Invalid control frame")
    finally:
        if moving:
            await asyncio.to_thread(controller.stop_motion)
        await asyncio.to_thread(_cancel_navigation_best_effort)
