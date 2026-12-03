"""Short AI calls for the set-up wizard: the engineer is waiting on the page,
so they run with little reasoning effort, a short time limit and without the
IDE knowledge the long analysis steps get."""
from __future__ import annotations


def quick_chat(prov, messages: list[dict], timeout: float = 40.0) -> str:
    try:
        return prov._chat(messages, effort="low", timeout=timeout, knowledge=False)  # noqa: SLF001
    except TypeError:                       # a provider without these options
        return prov._chat(messages)         # noqa: SLF001
