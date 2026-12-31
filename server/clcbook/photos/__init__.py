"""Photos: the library, and the smaller copies that are shown.

Only the process of photos/making.py decodes a picture. The server and the worker never import that
module, nor photos/reading.py.
"""

# The kinds of jobs.
PHOTOS = "photos"  # makes the copies
PHOTO_LOOK = "photo_look"  # looks at a file before a photo gets it
PHOTO_FOLDER = "photo_folder"  # takes in what stands in a folder on the server
