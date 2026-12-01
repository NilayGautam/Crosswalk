import subprocess
import webbrowser
from pathlib import Path

from crosswalk_cli.runs import ExamplesWorker, open_file


def test_cli_tests_do_not_open_a_browser(monkeypatch):
    """The CLI suite must not open a browser, even without an opened recorder."""
    calls = []

    class Browser:
        def open(self, url, new=0, autoraise=True):
            calls.append(url)
            return True

    monkeypatch.setattr(webbrowser, "get", lambda *args: Browser())
    assert webbrowser.open("http://crosswalk.test/canvas/?session=s1")
    assert calls == []


def test_cli_tests_do_not_launch_a_file_app(monkeypatch, tmp_path: Path):
    """The default examples opener must not launch an app during CLI tests."""

    def launch(*args, **kwargs):
        raise AssertionError("A desktop app was launched")

    monkeypatch.setattr(subprocess, "Popen", launch)
    examples = tmp_path / "examples.csv"
    examples.write_text("left,right\nNorthwind,Northwind Traders\n")
    worker = ExamplesWorker(tmp_path, lambda: tmp_path)
    assert worker.opener is open_file
    assert worker.opener(examples)
