"""The Depth Spine workspace: one shared depth axis for the whole borehole.

Two ways to render it, because two deployments can support different things:

``depth_spine``
    The Streamlit custom component. Interactive - the analyst drags the screens
    and signs the stages, and :mod:`.kept` keeps both for the hole. Needs a
    server that can serve the built frontend from disk, so it needs the real
    Streamlit runtime.

``render_static``
    A self-contained page for :func:`streamlit.iframe`. Draws the identical
    workspace with the payload baked in, and reports nothing back. This is
    what the in-browser (WebAssembly) demo gets, where there is no server to
    serve a component from.

Both draw the same payload, so the demo shows the same figures as the app; only
the screen handles are inert. Importing this module never requires either build
to be present - the guards fire when you actually try to render.
"""

from __future__ import annotations

import atexit
import os
from contextlib import ExitStack
from functools import lru_cache
from importlib import resources
from pathlib import Path
from typing import Any

from . import kept
from .inline import STATIC_BUILD, render_static, static_build_available
from .projects import SAMPLES, SampleProject, available, load
from .view import SpineInputs, build_view

__all__ = [
    "depth_spine",
    "render_static",
    "static_build_available",
    "component_available",
    "frontend_dir",
    "build_view",
    "kept",
    "SpineInputs",
    "SampleProject",
    "SAMPLES",
    "available",
    "load",
    "BUILD_DIR",
    "STATIC_BUILD",
]

# A resource extracted from a zipped install must outlive the `with` block:
# Streamlit serves the component directory for as long as the server runs. On
# an ordinary wheel install this is a no-op returning the real path.
_FILES = ExitStack()
atexit.register(_FILES.close)


@lru_cache(maxsize=1)
def _packaged_frontend() -> Path | None:
    """The component build carried inside the installed package.

    Cached: ``as_file`` pushes onto the process-lifetime ExitStack, and
    component_available() is called on every Streamlit rerun, so resolving it
    afresh each time accumulated a context per rerun for the life of the
    server.
    """
    try:
        resource = resources.files("groundwater.depth_spine") / "frontend"
    except (ModuleNotFoundError, TypeError):
        return None
    try:
        path = _FILES.enter_context(resources.as_file(resource))
    except (FileNotFoundError, NotADirectoryError):
        return None
    # Probe the entry point, not the directory: an empty frontend/ left behind
    # by a failed build must not read as available.
    return path if (path / "index.html").is_file() else None


def _checkout_frontend() -> Path | None:
    """The Vite output in a source checkout, for a rebuild without reinstall."""
    path = Path(__file__).resolve().parents[3] / "ui" / "depth-spine" / "dist"
    return path if (path / "index.html").is_file() else None


def frontend_dir() -> Path | None:
    """Where the component's frontend actually is, or None if it is missing.

    The packaged copy wins. Resolving this through the package rather than
    through a path relative to the repository root is the whole point: the
    old ``parents[3]`` climbed out of site-packages entirely, so every
    pip-installed copy of the toolkit reported the Depth Spine unavailable
    and told the user to run npm, which is not a thing a wheel install has.
    """
    return _packaged_frontend() or _checkout_frontend()


#: Kept for backward compatibility; ``None`` when no build is present.
BUILD_DIR = frontend_dir()

_component = None


def component_available() -> bool:
    """True when the interactive component can be declared and rendered."""
    if os.environ.get("DEPTH_SPINE_DEV") == "1":
        return True
    if frontend_dir() is None:
        return False
    try:
        import streamlit.components.v1  # noqa: F401
    except Exception:  # noqa: BLE001 - an unimportable component is unavailable
        return False
    return True


def _declare():
    """Declare the component on first use.

    Declaring at import time would make the module unimportable wherever the
    frontend build is absent - which is exactly where the static fallback is
    needed - so this is deliberately lazy.
    """
    global _component
    if _component is not None:
        return _component
    import streamlit.components.v1 as components

    if os.environ.get("DEPTH_SPINE_DEV") == "1":
        _component = components.declare_component(
            "depth_spine", url="http://localhost:5173"
        )
    else:
        build = frontend_dir()
        if build is None:
            raise RuntimeError(
                "Frontend build not found. It ships inside the package at "
                "groundwater/depth_spine/frontend; reinstall with "
                "`pip install --force-reinstall groundwater-toolkit`, or in a "
                "source checkout run `npm install && npm run build` in "
                "ui/depth-spine/."
            )
        _component = components.declare_component("depth_spine", path=str(build))
    return _component


def depth_spine(
    view: dict[str, Any],
    *,
    ledger: dict[str, dict] | None = None,
    applied: str | None = None,
    signatory: str = "",
    key: str | None = None,
    default: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Render the workspace and return what the analyst last did in it.

    ``ledger`` is the signed stages to show and ``applied`` the ``id`` of the
    last act ``view`` and ``ledger`` take account of: the workspace draws an
    act as it was made until it sees that id come back. ``signatory`` is the
    name offered to sign the first stage with.

    Returns ``None`` until something happens, then a dict with ``id``,
    ``ledger`` (one record per signed stage, as :mod:`.kept` describes) and,
    where a screen was moved, ``screens`` as ``[[top, base], ...]``, or None
    for the generated design. The same value comes back on every later run;
    :func:`.kept.take_act` takes each act once.
    """
    return _declare()(
        view=view, ledger=ledger or {}, applied=applied, signatory=signatory, key=key, default=default,
    )
