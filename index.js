const express = require("express");
const cors = require("cors");
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
require("dotenv").config();
const stripe = require("stripe")(process.env.PAYMENT_SECRET_KEY);
const admin = require("firebase-admin");

const decoded = Buffer.from(process.env.FB_SERVICE_KEY, "base64").toString(
  "utf8"
);
const serviceAccount = JSON.parse(decoded);
const app = express();
const port = process.env.PORT || 3000;

// middleware
app.use(cors());
app.use(express.json());

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

const uri = `mongodb+srv://${process.env.DB_FIND_MY_MATE_USER}:${process.env.DB_FIND_MY_MATE_PASS}@cluster0.sbhwtfb.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    // Connect the client to the server	(optional starting in v4.7)
    // await client.connect();
    // Send a ping to confirm a successful connection
    // await client.db("Find-My-Mate").command({ ping: 1 });
    console.log(
      "Pinged your deployment. You successfully connected to MongoDB!"
    );
    const usersCollection = client.db("Find-My-Mate").collection("users");
    const biodatasCollection = client.db("Find-My-Mate").collection("biodatas");
    const favouritesCollection = client
      .db("Find-My-Mate")
      .collection("favorites");
    const paymentsCollection = client.db("Find-My-Mate").collection("payments");
    const successStoryCollection = client
      .db("Find-My-Mate")
      .collection("successStory");

    // middleware
    const verifyFBToken = async (req, res, next) => {
      const authHeader = req.headers.authorization;
      if (!authHeader) {
        return res.status(401).send({ message: "unauthorized access" });
      }
      const token = authHeader.split(" ")[1];
      if (!token) {
        return res.status(401).send({ message: "unauthorized access" });
      }

      // verify the token
      try {
        const decoded = await admin.auth().verifyIdToken(token);
        req.decoded = decoded;
        next();
      } catch (error) {
        return res.status(403).send({ message: "forbidden access" });
      }
    };
    const verifyAdmin = async (req, res, next) => {
      const email = req.decoded.email;

      const query = { email };

      const user = await usersCollection.findOne(query);

      if (!user || user.role !== "admin") {
        return res.status(403).send({ message: "forbidden access" });
      }
      next();
    };

    // user post api
    app.post("/users", async (req, res) => {
      try {
        const user = req.body;
        const existingUser = await usersCollection.findOne({
          email: user.email,
        });

        if (existingUser) {
          return res.status(200).send({ message: "User already exists" });
        }

        const result = await usersCollection.insertOne(user);
        res
          .status(201)
          .send({ message: "User created", insertedId: result.insertedId });
      } catch (error) {
        res.status(500).send({ error: "Failed to save user" });
      }
    });
    // GET /users/role/:email
    app.get("/users/role/:email", async (req, res) => {
      const email = req.params.email;
      const user = await usersCollection.findOne({ email });
      res.send({ role: user?.role || "user" });
    });
    // Get all users or filtered by name
    app.get("/users", verifyFBToken, async (req, res) => {
      const search = req.query.search || "";
      const query = {
        name: { $regex: search, $options: "i" },
      };
      const result = await usersCollection.find(query).toArray();
      res.send(result);
    });

    // Post bio data
    app.put("/biodatas", verifyFBToken, async (req, res) => {
      try {
        const newBiodata = req.body;
        const email = newBiodata.email;

        // Check if a biodata already exists for this email
        const existing = await biodatasCollection.findOne({ email });

        if (!existing) {
          // If not exists, generate a new biodataId
          const lastBiodata = await biodatasCollection
            .find({})
            .sort({ biodataId: -1 })
            .limit(1)
            .toArray();

          const lastId = lastBiodata.length > 0 ? lastBiodata[0].biodataId : 0;
          newBiodata.biodataId = lastId + 1;
        } else {
          // If exists, reuse existing biodataId
          newBiodata.biodataId = existing.biodataId;
        }

        // Perform upsert (update or insert)
        const result = await biodatasCollection.updateOne(
          { email },
          { $set: newBiodata },
          { upsert: true }
        );

        res.send({
          message: existing ? "Biodata updated" : "Biodata created",
          result,
        });
      } catch (error) {
        console.error(error);
        res.status(500).send({ error: "Failed to upsert biodata" });
      }
    });

    // Get biodata by user
    app.get("/biodatas/user/:email", verifyFBToken, async (req, res) => {
      try {
        const email = req.params.email;
        const biodata = await biodatasCollection.findOne({ email });

        if (!biodata) {
          return res.status(404).send({ message: "No biodata found" });
        }

        res.send(biodata);
      } catch (err) {
        res.status(500).send({ error: "Failed to fetch biodata" });
      }
    });
    // GET all biodatas (role-based contact info control)
    app.get("/all-biodatas", verifyFBToken, async (req, res) => {
      const { biodataType } = req.query;
      const query = {};

      if (biodataType) {
        query.biodataType = biodataType;
      }

      const result = await biodatasCollection
        .find(query, {
          projection: {
            email: 0,
            mobile: 0,
          },
        })
        .toArray();

      res.send(result);
    });
    // GET biodata by ID

    app.get("/biodata-details/:id", verifyFBToken, async (req, res) => {
      const { id } = req.params;
      const biodata = await biodatasCollection.findOne({
        _id: new ObjectId(id),
      });
      res.send(biodata);
    });
    // GET biodatas and pagination
    app.get("/biodatas", async (req, res) => {
      try {
        const {
          minAge,
          maxAge,
          biodataType,
          division,
          page = 1,
          limit = 15,
        } = req.query;

        const filter = {};

        if (minAge && maxAge) {
          filter.age = { $gte: parseInt(minAge), $lte: parseInt(maxAge) };
        }

        if (biodataType) {
          filter.biodataType = new RegExp(`^${biodataType}$`, "i");
        }

        if (division) {
          filter.permanentDivision = division;
        }

        const pageNumber = parseInt(page);
        const limitNumber = parseInt(limit);
        const skip = (pageNumber - 1) * limitNumber;

        const cursor = biodatasCollection
          .find(filter, {
            projection: {
              email: 0,
              mobile: 0,
            },
          })
          .sort({ biodataId: 1 })
          .skip(skip)
          .limit(limitNumber);

        const result = await cursor.toArray();
        const totalCount = await biodatasCollection.countDocuments(filter);

        res.send({
          biodatas: result,
          totalCount,
          currentPage: pageNumber,
          totalPages: Math.ceil(totalCount / limitNumber),
        });
      } catch (error) {
        console.error(error);
        res.status(500).send({ error: "Failed to fetch biodatas" });
      }
    });
    // GET all approved premium biodatas without email and mobile
    app.get("/premium-biodatas", async (req, res) => {
      try {
        const premiumFilter = { premiumStatus: "approved" };

        const premiumBiodatas = await biodatasCollection
          .find(premiumFilter, {
            projection: { email: 0, mobile: 0 }, // Exclude fields
          })
          .sort({ age: 1 }) // Optional: sort by age (default ascending)
          .toArray();

        res.send(premiumBiodatas);
      } catch (error) {
        console.error("Failed to fetch premium biodatas:", error);
        res.status(500).send({ error: "Failed to fetch premium biodatas" });
      }
    });

    // Save favourite
    app.post("/favourites", verifyFBToken, async (req, res) => {
      const { biodataId, userEmail } = req.body;

      if (!biodataId || !userEmail) {
        return res.status(400).send({ message: "Missing data" });
      }

      const existing = await favouritesCollection.findOne({ userEmail });

      if (existing) {
        const alreadyExists = existing.biodataIds?.includes(biodataId);

        if (alreadyExists) {
          return res.status(409).send({ message: "Already in favourites" });
        }

        const updateResult = await favouritesCollection.updateOne(
          { userEmail },
          { $push: { biodataIds: biodataId } }
        );

        return res.status(200).send({ updated: true });
      } else {
        const result = await favouritesCollection.insertOne({
          userEmail,
          biodataIds: [biodataId], // Saving as plain string
          createdAt: new Date(),
        });

        return res.status(201).send({ insertedId: result.insertedId });
      }
    });

    // GET favorites
    app.get("/favourites/:email", verifyFBToken, async (req, res) => {
      const { email } = req.params;

      try {
        const favDoc = await favouritesCollection.findOne({ userEmail: email });

        if (!favDoc || !favDoc.biodataIds?.length) {
          return res.send([]);
        }

        const biodatas = await biodatasCollection
          .find({ biodataId: { $in: favDoc.biodataIds } })
          .toArray();

        res.send(biodatas);
      } catch (err) {
        console.error("Error fetching favourites:", err);
        res.status(500).send({ message: "Internal server error" });
      }
    });

    // delete davorite biodata
    app.delete(
      "/favourites/:email/:biodataId",
      verifyFBToken,
      async (req, res) => {
        const { email, biodataId } = req.params;
        const biodataIdNumber = Number(biodataId); // Convert to number

        try {
          const result = await favouritesCollection.updateOne(
            { userEmail: email },
            { $pull: { biodataIds: biodataIdNumber } } // Pull number, not string
          );

          if (result.modifiedCount > 0) {
            return res.send({
              success: true,
              message: "Biodata removed from favourites.",
            });
          } else {
            return res
              .status(404)
              .send({ message: "Biodata ID not found in favourites." });
          }
        } catch (error) {
          console.error("Error deleting biodata from favourites:", error);
          return res.status(500).send({ message: "Internal server error" });
        }
      }
    );
    // Payment intent
    app.post("/create-payment-intent", async (req, res) => {
      const { premiumCost } = req.body;

      if (!premiumCost) {
        return res.status(400).json({ error: "premiumCost is required" });
      }

      // Convert dollars to cents
      const amountInCents = Math.round(premiumCost * 100);

      try {
        const paymentIntent = await stripe.paymentIntents.create({
          amount: amountInCents,
          currency: "usd", // or your currency
          payment_method_types: ["card"],
        });

        res.json({ clientSecret: paymentIntent.client_secret });
      } catch (error) {
        console.error("Stripe PaymentIntent Error:", error);
        res.status(500).json({ error: error.message });
      }
    });
    // PATCH /biodatas/premium-status/:id
    app.patch(
      "/biodatas/premium-status/:id",
      verifyFBToken,
      async (req, res) => {
        const id = req.params.id;
        const { premiumStatus } = req.body;

        try {
          // Step 1: Update the biodata with the new status
          const updateBiodataResult = await biodatasCollection.updateOne(
            { _id: new ObjectId(id) },
            {
              $set: {
                premiumStatus, // pending or approved
              },
            }
          );

          // Step 2: Find the biodata to get the user email
          const biodata = await biodatasCollection.findOne({
            _id: new ObjectId(id),
          });

          if (!biodata?.email) {
            return res
              .status(404)
              .send({ message: "User email not found in biodata" });
          }

          // Step 3: Update usersCollection to mark isPremiumRequested: true
          const updateUserResult = await usersCollection.updateOne(
            {
              email: { $regex: new RegExp(`^${biodata.email}$`, "i") },
            },
            {
              $set: { isPremiumRequested: true },
            }
          );

          res.send({
            updateBiodataResult,
            updateUserResult,
            message: "Premium request updated in biodata and user",
          });
        } catch (error) {
          console.error("Error updating premium status:", error);
          res.status(500).send({ message: "Something went wrong." });
        }
      }
    );

    // save payments information
    app.post("/payments", async (req, res) => {
      const {
        id,
        email,
        amount,
        paymentIntentId,
        createdAt,
        RequestedContactId,
      } = req.body;

      try {
        const result = await paymentsCollection.insertOne({
          UserBiodataId: id || null,
          RequestedBiodataIds: RequestedContactId || null,
          email,
          amount,
          paymentIntentId,
          createdAt: new Date(createdAt),
        });

        res.status(201).send({ insertedId: result.insertedId });
      } catch (err) {
        console.error("Payment log error:", err);
        res.status(500).send({ message: "Internal server error" });
      }
    });
    // contact request
    app.post("/contact-requests", async (req, res) => {
      const { biodataId, userEmail } = req.body;

      try {
        // Step 1: Find your biodata by email
        const result = await biodatasCollection.updateOne(
          { email: userEmail },
          {
            $addToSet: {
              contactRequests: {
                biodataId: parseInt(biodataId),
                status: "pending",
              },
            },
          }
        );

        if (result.modifiedCount > 0) {
          res.send({ success: true });
        } else {
          res.status(404).send({
            message: "Your biodata not found or request already exists",
          });
        }
      } catch (err) {
        console.error("Failed to save contact request:", err);
        res.status(500).send({ message: "Failed to save request." });
      }
    });
    // ✅ Fetch current user's biodata to get their contactRequests array
    app.get("/my-contact-requests/:email", verifyFBToken, async (req, res) => {
      const { email } = req.params;

      try {
        const userBiodata = await biodatasCollection.findOne({ email });

        if (!userBiodata || !userBiodata.contactRequests) {
          return res.send([]);
        }

        const biodataIds = userBiodata.contactRequests.map((r) => r.biodataId);

        const matchedBiodatas = await biodatasCollection
          .find({ biodataId: { $in: biodataIds } })
          .toArray();

        const results = userBiodata.contactRequests.map((req) => {
          const biodata = matchedBiodatas.find(
            (b) => b.biodataId === req.biodataId
          );
          return {
            name: biodata?.name || "Unknown",
            biodataId: req.biodataId,
            status: req.status,
            mobile: req.status === "approved" ? biodata?.mobile : null,
            email: req.status === "approved" ? biodata?.email : null,
          };
        });

        res.send(results);
      } catch (err) {
        console.error("Failed to get contact requests:", err);
        res.status(500).send({ message: "Server error" });
      }
    });
    // delete a contact request
    app.patch(
      "/my-contact-requests/remove",
      verifyFBToken,
      async (req, res) => {
        const { userEmail, biodataId } = req.body;

        try {
          const result = await biodatasCollection.updateOne(
            { email: userEmail },
            { $pull: { contactRequests: { biodataId: parseInt(biodataId) } } }
          );

          res.send(result);
        } catch (error) {
          console.error("Error removing contact request:", error);
          res.status(500).send({ message: "Internal server error" });
        }
      }
    );

    // Admin dashboard api
    app.get(
      "/dashboard-stats",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        try {
          const totalBiodata =
            await biodatasCollection.estimatedDocumentCount();
          const maleCount = await biodatasCollection.countDocuments({
            biodataType: "Male",
          });
          const femaleCount = await biodatasCollection.countDocuments({
            biodataType: "Female",
          });
          const premiumCount = await biodatasCollection.countDocuments({
            premiumStatus: "approved",
          });

          const payments = await paymentsCollection.find().toArray();
          const totalRevenue = payments.reduce(
            (sum, item) => sum + (item.amount || 0),
            0
          );
          const successCount =
            await successStoryCollection.estimatedDocumentCount();

          res.send({
            totalBiodata,
            maleCount,
            femaleCount,
            premiumCount,
            totalRevenue,
            successCount,
          });
        } catch (err) {
          console.error(err);
          res.status(500).send({ message: "Failed to fetch dashboard stats" });
        }
      }
    );

    // Make user admin
    app.patch(
      "/users/admin/:id",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        const id = req.params.id;
        const result = await usersCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: { role: "admin" } }
        );
        res.send(result);
      }
    );
    app.patch(
      "/users/make-premium/:email",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        const email = req.params.email;

        try {
          // 1. Update user role to 'premium'
          const updateUser = await usersCollection.updateOne(
            { email },
            { $set: { role: "premium" } }
          );

          // 2. Update user's biodata to set premiumStatus = "approved"
          const updateBiodata = await biodatasCollection.updateOne(
            { email },
            { $set: { premiumStatus: "approved" } }
          );

          res.send({
            success: true,
            message: "User promoted to premium and biodata updated.",
            updateUser,
            updateBiodata,
          });
        } catch (error) {
          console.error("Error updating premium status:", error);
          res.status(500).send({
            success: false,
            message: "Failed to update premium status.",
          });
        }
      }
    );
    // get all pending request
    app.get(
      "/users/premium-requests",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        try {
          const result = await usersCollection
            .aggregate([
              {
                $lookup: {
                  from: "biodatas",
                  localField: "email",
                  foreignField: "email",
                  as: "biodata",
                },
              },
              { $unwind: "$biodata" },
              {
                $match: {
                  "biodata.premiumStatus": "pending",
                },
              },
              {
                $project: {
                  _id: 1,
                  name: 1,
                  email: 1,
                  biodataId: "$biodata.biodataId",
                },
              },
            ])
            .toArray();

          res.send(result);
        } catch (error) {
          console.error("Error fetching premium requests:", error);
          res
            .status(500)
            .send({ success: false, message: "Internal Server Error" });
        }
      }
    );
    // Get all requested contact
    app.get(
      "/biodatas/contact-requests",
      verifyFBToken,
      verifyAdmin,

      async (req, res) => {
        try {
          const result = await biodatasCollection
            .aggregate([
              {
                $unwind: "$contactRequests",
              },
              {
                $match: {
                  "contactRequests.status": "pending", // 👈 Filter only pending
                },
              },
              {
                $project: {
                  name: 1,
                  email: 1,
                  biodataId: "$contactRequests.biodataId",
                  status: "$contactRequests.status",
                },
              },
            ])
            .toArray();

          res.send(result);
        } catch (error) {
          console.error("Error fetching contact requests:", error);
          res
            .status(500)
            .send({ success: false, message: "Internal Server Error" });
        }
      }
    );

    // PATCH: Approve contact request inside biodatas collection
    app.patch(
      "/biodatas/approve-contact-request",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        const { userEmail, biodataId } = req.body;

        try {
          const result = await biodatasCollection.updateOne(
            {
              email: userEmail,
              "contactRequests.biodataId": biodataId,
            },
            {
              $set: {
                "contactRequests.$.status": "approved",
              },
            }
          );

          res.send({ success: true, modifiedCount: result.modifiedCount });
        } catch (error) {
          console.error("Error approving contact request:", error);
          res
            .status(500)
            .send({ success: false, message: "Internal Server Error" });
        }
      }
    );
    // POST success story
    app.post("/success-story", verifyFBToken, async (req, res) => {
      const story = req.body;
      const result = await successStoryCollection.insertOne(story);
      res.send(result);
    });
    // Get all success story
    app.get("/success-story", async (req, res) => {
      const stories = await successStoryCollection.find().toArray();
      res.send(stories);
    });
  } finally {
    // Ensures that the client will close when you finish/error
    // await client.close();
  }
}
run().catch(console.dir);

app.get("/", (req, res) => {
  res.send("FindMyMate API is running");
});

app.listen(port, () => {
  console.log(`Your app listening on port ${port}`);
});
