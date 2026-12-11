"""Harbor agent: Harbor's own Pi adapter plus the Copperline router plugin (configuration Best).

Use with:  harbor run --agent harbor_ext.copperline_pi:CopperlinePi -m anthropic/claude-opus-5-5 --ak version=1.8.0 ...
(PYTHONPATH must include the repository root; scripts/run_config.sh does this.)

What changes compared with `-a pi`:
  * install(): after Pi is installed, uploads plugin/ and policy/ to /tmp/copperline.
  * build_cli_flags(): adds `--extension /tmp/copperline/plugin/index.ts` to the pi command.
  * exec_as_agent(): for the pi run only, adds the plugin's environment: the trace folder under
    Harbor's agent log dir (downloaded after the trial), the task id, the Gemini key for sub-tasks,
    and COPPERLINE_SELECT_ROUTER=1 so the plugin selects `copperline/router` at session start.
    Keys are read from this process's environment (harbor --env-file .env), never put on the
    command line or in Harbor's job config, so they do not end up in runs/.
The model given with -m only satisfies Harbor's credential check (provider anthropic).
"""

import os
import shlex
from pathlib import Path, PurePosixPath

from harbor.agents.installed.pi import Pi
from harbor.environments.base import BaseEnvironment

REPO = Path(__file__).resolve().parent.parent
REMOTE = PurePosixPath("/tmp/copperline")
EXTENSION = REMOTE / "plugin" / "index.ts"
PASS_THROUGH = ("GEMINI_API_KEY", "COPPERLINE_ROUTING")


class CopperlinePi(Pi):
    @staticmethod
    def name() -> str:
        return "copperline-pi"

    async def install(self, environment: BaseEnvironment) -> None:
        await super().install(environment)
        await environment.upload_dir(REPO / "plugin", (REMOTE / "plugin").as_posix())
        await environment.upload_dir(REPO / "policy", (REMOTE / "policy").as_posix())
        await self.exec_as_agent(environment, command=f"test -r {shlex.quote(EXTENSION.as_posix())} && ls {REMOTE}")

    def build_cli_flags(self) -> str:
        base = super().build_cli_flags()
        ext = f"--extension {shlex.quote(EXTENSION.as_posix())}"
        return f"{base} {ext}".strip()

    async def exec_as_agent(self, environment, command, env=None, **kwargs):
        if "pi --print" in command:
            env = dict(env or {})
            env["COPPERLINE_TRACE_DIR"] = (PurePosixPath(str(self.environment_logs_dir)) / "copperline").as_posix()
            env["COPPERLINE_POLICY_DIR"] = (REMOTE / "policy").as_posix()
            env["COPPERLINE_SELECT_ROUTER"] = "1"
            # Trial folder name, e.g. fabfuel__circuitbreaker-67__9YXMeqt (logs_dir = <trial>/agent).
            env["COPPERLINE_TASK_ID"] = Path(str(self.logs_dir)).parent.name
            for key in PASS_THROUGH:
                if os.environ.get(key):
                    env[key] = os.environ[key]
        return await super().exec_as_agent(environment, command, env=env, **kwargs)
