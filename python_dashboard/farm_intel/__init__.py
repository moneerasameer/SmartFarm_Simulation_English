"""Multi-Farm Intelligence extension for the Smart Farm project.

This package lets the dashboard import agricultural data from *external* farms
(CSV, Excel, JSON, PDF or a manual form), map each dataset onto one common
internal agricultural data model, analyse it, compare farms and answer
questions about the data.

Design rules (see ``FARM_INTELLIGENCE.md``):

* External farm data is stored apart from the project's own simulated dataset
  (``data/sensor_data.csv``) and is never written into it.
* Every value carries a provenance label: measured, uploaded, estimated or
  synthetic. Converted values and inferred units are recorded as assumptions.
* Nothing here talks to hardware. External data is *not* connected to the
  Smart Farm sensors, LoRa link, pump or FPGA models.
"""

from .model import CANONICAL_FIELDS, PROVENANCE_LABELS  # noqa: F401

__all__ = ["CANONICAL_FIELDS", "PROVENANCE_LABELS"]
