"""What may be sent for a source, and how large each may be."""

from clcbook.attached import kinds
from clcbook.uploads import Purpose, register

MEGABYTE = 1_000_000
PURPOSES: dict[kinds.Kind, Purpose] = {
    "text": Purpose("source_text", 200 * MEGABYTE, kinds.of_text),
    # Three hours without any packing are 1.9 GB.
    "recording": Purpose("recording", 2_000 * MEGABYTE, kinds.of_recording),
    "transcript": Purpose("transcript", 5 * MEGABYTE, kinds.of_transcript),
}
for purpose in PURPOSES.values():
    register(purpose)
