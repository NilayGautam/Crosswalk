import importlib
import pkgutil

import crosswalk_runtime
import crosswalk_runtime.templates


def _modules(package):
    return [info.name for info in pkgutil.walk_packages(package.__path__, package.__name__ + ".")]


def test_every_runtime_module_imports():
    names = _modules(crosswalk_runtime)
    assert "crosswalk_runtime.templates.read" in names
    for name in names:
        importlib.import_module(name)


def test_every_template_module_imports():
    for name in _modules(crosswalk_runtime.templates):
        importlib.import_module(name)
