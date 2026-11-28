"""The runtime's version, which every compiled script and cached step is tied to."""

from importlib.metadata import version

VERSION = version("crosswalk-runtime")
