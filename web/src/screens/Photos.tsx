import { useForThisVisit } from "../forms/useForThisVisit";
import { usePhotos } from "../photos/PhotosProvider";
import { Wall } from "../photos/Wall";
import { Layout } from "../ui/Layout";
import { Title } from "../ui/Title";

/** /photos */
export function Photos() {
  const { tell } = usePhotos(false);
  useForThisVisit(tell);
  return (
    <Layout menu account>
      <div className="sources photos">
        <Wall head={<Title>Photos</Title>} />
      </div>
    </Layout>
  );
}
