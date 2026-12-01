"""The Crosswalk command line tool."""

from importlib.metadata import version

# The source says 0.0.0.dev0; the release job writes the real version into the
# package while building it, so it is read back from the installed package.
__version__ = version("crosswalk-cli")
