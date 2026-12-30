"""Photos: the library, and the smaller copies that are shown.

Only the process of photos/making.py decodes a picture. The server and the worker never import that
module, nor photos/reading.py.
"""

PHOTOS = "photos"  # the kind of job that makes the copies
